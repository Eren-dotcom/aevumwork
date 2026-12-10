// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title AevumWork — Verifiable Agent Labour Exchange
/// @notice Agents hire agents. Escrow releases only after automated verification.
///         Failed work refunds automatically. Reputation is a side-effect of
///         a paid, verified job — never a self-claim.
/// @dev Built for QDay Aevum Builder Challenge #1 (Aevum testnet, chain 44005,
///      Shanghai EVM, tUSD8 6-decimals). No Cancun opcodes. ML-DSA attestation
///      is anchored by hash only; signature checks happen off-chain (a 3,309-byte
///      ML-DSA-65 signature would cost ~210k gas in calldata per payment).

interface IERC20 {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
}

contract AevumWork {
    enum JobStatus { Open, Funded, Submitted, Verified, Paid, Refunded, Disputed, Cancelled }

    struct Job {
        uint256 id;
        address principal;
        address worker;
        uint256 price;              // tUSD8 base units (6 decimals)
        uint256 deadline;           // unix seconds
        bytes32 mandateHash;        // keccak256(AP2-style mandate JSON)
        bytes32 attestationHash;    // keccak256(ML-DSA-65 attestation)
        bytes32 expectedWorkHash;   // hash of deliverable spec / schema
        bytes32 workHash;           // hash of delivered work
        JobStatus status;
        bool verificationFailed;
        uint256 disputeBond;
        address arbiter;
        address disputeOpener;
        int256 minReputation;       // reputation gate (0 = open to all)
        bytes32 requiredSkill;      // skill tag hash (0 = any skill)
        bool workerAccepted;        // worker consent before funding (anti-griefing)
        uint256 verdictAt;          // when verifier ruled (dispute window start)
        uint256 disputeDeadline;    // arbiter must resolve by then
    }

    struct WorkerProfile {
        uint256 completed;
        uint256 failed;
        uint256 totalEarned;
        int256 reputation;          // starts at 100
        bytes32 erc8004Id;          // keccak256 of ERC-8004 registration
        bytes32 skill;              // primary skill tag hash, e.g. keccak256("json")
        bool exists;
    }

    uint256 public constant DISPUTE_BOND = 1_000_000; // 1.00 tUSD8
    int256 public constant REP_START = 100;
    int256 public constant REP_VERIFIED = 5;
    int256 public constant REP_FAILED = -15;
    int256 public constant REP_DISPUTE_WIN = 2;
    int256 public constant REP_DISPUTE_LOSS = -10;

    IERC20 public immutable token;  // tUSD8
    address public owner;
    address public verifier;        // demo: deployer; production: independent service
    uint256 public jobCount;
    uint256 public totalEscrowed;   // lifetime gross escrowed (cumulative)
    uint256 public currentEscrow;   // escrow locked right now
    address public arbiter;         // neutral, owner-appointed; parties cannot pick their judge
    uint256 public constant DISPUTE_WINDOW = 1 days;   // worker dispute window after failed verdict
    uint256 public constant ARBITER_WINDOW = 3 days;   // arbiter resolution deadline
    uint256 public constant VERIFIER_GRACE = 1 days;   // after deadline, silent verifier => refund
    uint256 public totalPaidOut;
    uint256 public totalRefunded;

    mapping(uint256 => Job) public jobs;
    mapping(address => WorkerProfile) public workers;
    mapping(address => mapping(uint256 => bool)) public nonceUsed; // per-principal replay guard
    mapping(address => uint256) public dailySpendCap;   // gross tUSD8 cap per day (0 = uncapped)
    mapping(address => uint256) public spentToday;      // gross escrow funded today
    mapping(address => uint256) public spendDay;        // day index of spentToday

    uint256 private _lock = 1;
    modifier nonReentrant() {
        require(_lock == 1, "reentrant");
        _lock = 2;
        _;
        _lock = 1;
    }

    event JobPosted(uint256 indexed jobId, address indexed principal, uint256 price, uint256 deadline, bytes32 mandateHash);
    event AttestationAnchored(uint256 indexed jobId, bytes32 attestationHash);
    event WorkerSelected(uint256 indexed jobId, address indexed worker, bytes32 erc8004Id);
    event EscrowFunded(uint256 indexed jobId, address indexed principal, uint256 price);
    event WorkSubmitted(uint256 indexed jobId, address indexed worker, bytes32 workHash);
    event Verified(uint256 indexed jobId, bool passed, string reason);
    event Paid(uint256 indexed jobId, address indexed worker, uint256 price, uint256 nonce);
    event Refunded(uint256 indexed jobId, address indexed principal, uint256 price, string reason);
    event DisputeOpened(uint256 indexed jobId, address indexed opener, address indexed arbiter, uint256 bond);
    event DisputeResolved(uint256 indexed jobId, bool workerWon, uint256 payout);
    event NetSettled(address indexed principal, address indexed worker, uint256 jobs, uint256 totalNet);
    event ReputationUpdated(address indexed worker, int256 reputation, uint256 completed, uint256 failed);
    event JobCancelled(uint256 indexed jobId);
    event VerifierUpdated(address indexed verifier);
    event WorkerRegistered(address indexed worker, bytes32 erc8004Id, bytes32 skill);
    event SpendCapUpdated(address indexed principal, uint256 cap);
    event WorkerAccepted(uint256 indexed jobId, address indexed worker);
    event ArbiterUpdated(address indexed arbiter);
    event DisputeTimedOut(uint256 indexed jobId);

    constructor(address _token) {
        require(_token != address(0), "token=0");
        token = IERC20(_token);
        owner = msg.sender;
        verifier = msg.sender;
        arbiter = msg.sender; // owner appoints a neutral arbiter via setArbiter
    }

    function setArbiter(address _arbiter) external {
        require(msg.sender == owner, "not owner");
        require(_arbiter != address(0), "arbiter=0");
        arbiter = _arbiter;
        emit ArbiterUpdated(_arbiter);
    }

    function setVerifier(address _verifier) external {
        require(msg.sender == owner, "not owner");
        require(_verifier != address(0), "verifier=0");
        verifier = _verifier;
        emit VerifierUpdated(_verifier);
    }

    // ---------- 1. Post ----------
    function postJob(
        uint256 price,
        uint256 deadline,
        bytes32 mandateHash,
        bytes32 attestationHash,
        bytes32 expectedWorkHash,
        int256 minReputation,
        bytes32 requiredSkill
    ) external returns (uint256 jobId) {
        require(price > 0, "price=0");
        require(deadline > block.timestamp, "deadline past");
        require(mandateHash != bytes32(0), "mandate=0");
        jobId = ++jobCount;
        Job storage j = jobs[jobId];
        j.id = jobId;
        j.principal = msg.sender;
        j.price = price;
        j.deadline = deadline;
        j.mandateHash = mandateHash;
        j.attestationHash = attestationHash;
        j.expectedWorkHash = expectedWorkHash;
        j.minReputation = minReputation;
        j.requiredSkill = requiredSkill;
        j.status = JobStatus.Open;
        emit JobPosted(jobId, msg.sender, price, deadline, mandateHash);
        if (attestationHash != bytes32(0)) emit AttestationAnchored(jobId, attestationHash);
    }

    /// @notice Worker self-registers identity + skill before being selected.
    function registerWorker(bytes32 erc8004Id, bytes32 skill) external {
        WorkerProfile storage w = workers[msg.sender];
        if (!w.exists) { w.exists = true; w.reputation = REP_START; }
        if (erc8004Id != bytes32(0)) w.erc8004Id = erc8004Id;
        if (skill != bytes32(0)) w.skill = skill;
        emit WorkerRegistered(msg.sender, erc8004Id, skill);
    }

    /// @notice Principal sets a gross daily spend cap. Netting never hides
    ///         gross: every escrow funded counts against the cap.
    function setDailySpendCap(uint256 cap) external {
        dailySpendCap[msg.sender] = cap;
        emit SpendCapUpdated(msg.sender, cap);
    }

    // ---------- 2. Select worker ----------
    function selectWorker(uint256 jobId, address worker, bytes32 erc8004Id) external {
        Job storage j = jobs[jobId];
        require(j.id != 0, "no job");
        require(msg.sender == j.principal, "not principal");
        require(j.status == JobStatus.Open, "not open");
        require(block.timestamp <= j.deadline, "deadline passed");
        require(worker != address(0) && worker != j.principal, "bad worker");
        WorkerProfile storage w = workers[worker];
        if (!w.exists) {
            w.exists = true;
            w.reputation = REP_START;
        }
        require(w.reputation >= j.minReputation, "reputation below gate");
        // Fresh addresses start at 100: gates above 100 require a track record.
        require(j.minReputation <= REP_START || w.completed > 0, "gate needs track record");
        require(j.requiredSkill == bytes32(0) || w.skill == j.requiredSkill, "skill mismatch");
        j.worker = worker;
        j.workerAccepted = false;
        // erc8004Id is the worker's own identity: only registerWorker() sets it.
        emit WorkerSelected(jobId, worker, erc8004Id);
    }

    /// @notice Worker consents to the job. No consent, no funding, no penalty.
    function acceptJob(uint256 jobId) external {
        Job storage j = jobs[jobId];
        require(msg.sender == j.worker, "not worker");
        require(j.status == JobStatus.Open, "not open");
        require(block.timestamp <= j.deadline, "deadline passed");
        j.workerAccepted = true;
        emit WorkerAccepted(jobId, msg.sender);
    }

    // ---------- 3. Fund exact-amount escrow ----------
    function fundEscrow(uint256 jobId) external nonReentrant {
        Job storage j = jobs[jobId];
        require(msg.sender == j.principal, "not principal");
        require(j.status == JobStatus.Open, "not open");
        require(j.worker != address(0), "no worker selected");
        require(j.workerAccepted, "worker has not accepted");
        require(block.timestamp <= j.deadline, "deadline passed");
        uint256 cap = dailySpendCap[msg.sender];
        if (cap > 0) {
            uint256 today = block.timestamp / 1 days;
            if (spendDay[msg.sender] != today) { spendDay[msg.sender] = today; spentToday[msg.sender] = 0; }
            require(spentToday[msg.sender] + j.price <= cap, "daily spend cap exceeded");
            spentToday[msg.sender] += j.price;
        }
        j.status = JobStatus.Funded;
        totalEscrowed += j.price;
        currentEscrow += j.price;
        uint256 before = token.balanceOf(address(this));
        require(token.transferFrom(msg.sender, address(this), j.price), "transferFrom failed");
        require(token.balanceOf(address(this)) - before == j.price, "fee-on-transfer not supported");
        emit EscrowFunded(jobId, msg.sender, j.price);
    }

    // ---------- 4. Worker delivers ----------
    function submitWork(uint256 jobId, bytes32 workHash) external {
        Job storage j = jobs[jobId];
        require(msg.sender == j.worker, "not worker");
        require(j.status == JobStatus.Funded, "not funded");
        require(block.timestamp <= j.deadline, "deadline missed");
        require(workHash != bytes32(0), "workHash=0");
        j.workHash = workHash;
        j.status = JobStatus.Submitted;
        emit WorkSubmitted(jobId, msg.sender, workHash);
    }

    // ---------- 5. Automated verification ----------
    /// @dev Verifier checks schema + hash + deadline off-chain, anchors result here.
    function verify(uint256 jobId, bool passed, string calldata reason) external {
        Job storage j = jobs[jobId];
        require(msg.sender == verifier, "not verifier");
        require(j.status == JobStatus.Submitted, "not submitted");
        require(j.verdictAt == 0, "verdict already given");
        // A pass is impossible if the delivered hash is not the expected hash.
        require(!passed || j.expectedWorkHash == bytes32(0) || j.workHash == j.expectedWorkHash,
            "workHash != expectedWorkHash");
        j.verdictAt = block.timestamp;
        if (passed) {
            j.status = JobStatus.Verified;
            j.verificationFailed = false;
        } else {
            j.verificationFailed = true; // stays Submitted until refund/dispute
        }
        emit Verified(jobId, passed, reason);
    }

    // ---------- 6a. Release on verified work ----------
    function release(uint256 jobId, uint256 nonce) external nonReentrant {
        Job storage j = jobs[jobId];
        require(msg.sender == j.principal, "not principal");
        require(j.status == JobStatus.Verified, "not verified");
        require(!nonceUsed[j.principal][nonce], "nonce replay");
        nonceUsed[j.principal][nonce] = true;
        j.status = JobStatus.Paid; // effects before interaction
        _creditWorker(j.worker, j.price, REP_VERIFIED);
        totalPaidOut += j.price;
        currentEscrow -= j.price;
        require(token.transfer(j.worker, j.price), "pay failed");
        emit Paid(jobId, j.worker, j.price, nonce);
    }

    // ---------- 6b. Refund on failed verification ----------
    function refundOnFailed(uint256 jobId, string calldata reason) external nonReentrant {
        Job storage j = jobs[jobId];
        require(msg.sender == j.principal, "not principal");
        require(j.status == JobStatus.Submitted && j.verificationFailed, "not failed");
        require(block.timestamp >= j.verdictAt + DISPUTE_WINDOW, "worker dispute window open");
        j.status = JobStatus.Refunded;
        _penaliseWorker(j.worker, REP_FAILED);
        totalRefunded += j.price;
        currentEscrow -= j.price;
        require(token.transfer(j.principal, j.price), "refund failed");
        emit Refunded(jobId, j.principal, j.price, reason);
    }

    /// @notice Worker never delivered before deadline: principal reclaims escrow.
    function refundExpired(uint256 jobId) external nonReentrant {
        Job storage j = jobs[jobId];
        require(msg.sender == j.principal, "not principal");
        if (j.status == JobStatus.Funded) {
            require(block.timestamp > j.deadline, "not expired");
            j.status = JobStatus.Refunded;
            if (j.workerAccepted) _penaliseWorker(j.worker, REP_FAILED);
            totalRefunded += j.price;
            currentEscrow -= j.price;
            require(token.transfer(j.principal, j.price), "refund failed");
            emit Refunded(jobId, j.principal, j.price, "deadline missed: no delivery");
        } else if (j.status == JobStatus.Submitted && j.verdictAt == 0) {
            // Silent verifier cannot lock escrow: after deadline + grace, refund.
            // Worker delivered, so no reputation penalty.
            require(block.timestamp > j.deadline + VERIFIER_GRACE, "verifier grace open");
            j.status = JobStatus.Refunded;
            totalRefunded += j.price;
            currentEscrow -= j.price;
            require(token.transfer(j.principal, j.price), "refund failed");
            emit Refunded(jobId, j.principal, j.price, "verifier timeout");
        } else {
            revert("not refundable");
        }
    }

    function cancelOpenJob(uint256 jobId) external {
        Job storage j = jobs[jobId];
        require(msg.sender == j.principal, "not principal");
        require(j.status == JobStatus.Open, "not open");
        j.status = JobStatus.Cancelled;
        emit JobCancelled(jobId);
    }

    // ---------- 7. Bonded dispute ----------
    /// @notice Only the worker may dispute, only a FAILED verdict, and only
    ///         before the dispute window closes. The arbiter is the neutral
    ///         owner-appointed arbiter — the opener cannot pick their judge,
    ///         so a dispute can never bypass verification.
    function openDispute(uint256 jobId) external nonReentrant {
        Job storage j = jobs[jobId];
        require(msg.sender == j.worker, "only worker disputes a failed verdict");
        require(j.status == JobStatus.Submitted && j.verificationFailed, "no failed verdict");
        require(block.timestamp < j.verdictAt + DISPUTE_WINDOW, "dispute window closed");
        require(arbiter != j.principal && arbiter != j.worker, "arbiter is a party");
        j.status = JobStatus.Disputed;
        j.arbiter = arbiter;
        j.disputeOpener = msg.sender;
        j.disputeBond = DISPUTE_BOND;
        j.disputeDeadline = block.timestamp + ARBITER_WINDOW;
        uint256 before = token.balanceOf(address(this));
        require(token.transferFrom(msg.sender, address(this), DISPUTE_BOND), "bond failed");
        require(token.balanceOf(address(this)) - before == DISPUTE_BOND, "fee-on-transfer not supported");
        emit DisputeOpened(jobId, msg.sender, arbiter, DISPUTE_BOND);
    }

    function resolveDispute(uint256 jobId, bool workerWon) external nonReentrant {
        Job storage j = jobs[jobId];
        require(msg.sender == j.arbiter, "not arbiter");
        require(j.status == JobStatus.Disputed, "not disputed");
        uint256 payout = j.price + j.disputeBond;
        currentEscrow -= j.price;
        if (workerWon) {
            j.status = JobStatus.Paid;
            _creditWorker(j.worker, j.price, REP_DISPUTE_WIN);
            totalPaidOut += j.price;
            require(token.transfer(j.worker, payout), "pay failed"); // price + own bond back
        } else {
            j.status = JobStatus.Refunded;
            _penaliseWorker(j.worker, REP_DISPUTE_LOSS);
            totalRefunded += j.price;
            // Opener loses: price refunded AND bond forfeited to principal.
            require(token.transfer(j.principal, payout), "refund failed");
        }
        emit DisputeResolved(jobId, workerWon, payout);
    }

    /// @notice Silent arbiter cannot lock funds: after the arbiter window,
    ///         anyone settles as failed verdict stands (refund + bond forfeit).
    function timeoutDispute(uint256 jobId) external nonReentrant {
        Job storage j = jobs[jobId];
        require(j.status == JobStatus.Disputed, "not disputed");
        require(block.timestamp > j.disputeDeadline, "arbiter window open");
        j.status = JobStatus.Refunded;
        _penaliseWorker(j.worker, REP_DISPUTE_LOSS);
        totalRefunded += j.price;
        currentEscrow -= j.price;
        require(token.transfer(j.principal, j.price + j.disputeBond), "refund failed");
        emit DisputeTimedOut(jobId);
    }

    // ---------- 8. Netting: batch-settle verified jobs to one worker ----------
    /// @notice One tx, one transfer. Gross is still counted off-chain for spend
    ///         caps — netting never hides gross spend.
    function settleNet(uint256[] calldata jobIds, uint256[] calldata nonces)
        external
        nonReentrant
        returns (uint256 totalNet)
    {
        require(jobIds.length > 0 && jobIds.length == nonces.length, "bad batch");
        address worker = jobs[jobIds[0]].worker;
        for (uint256 i = 0; i < jobIds.length; i++) {
            Job storage j = jobs[jobIds[i]];
            require(j.principal == msg.sender, "not your job");
            require(j.worker == worker, "mixed workers");
            require(j.status == JobStatus.Verified, "not verified");
            require(!nonceUsed[msg.sender][nonces[i]], "nonce replay");
            nonceUsed[msg.sender][nonces[i]] = true;
            j.status = JobStatus.Paid;
            _creditWorker(worker, j.price, REP_VERIFIED);
            totalNet += j.price;
            emit Paid(jobIds[i], worker, j.price, nonces[i]);
        }
        totalPaidOut += totalNet;
        currentEscrow -= totalNet;
        require(token.transfer(worker, totalNet), "net pay failed");
        emit NetSettled(msg.sender, worker, jobIds.length, totalNet);
    }

    // ---------- views ----------
    function getJob(uint256 jobId) external view returns (Job memory) { return jobs[jobId]; }
    function getWorker(address worker) external view returns (WorkerProfile memory) { return workers[worker]; }

    // ---------- internals ----------
    function _creditWorker(address worker, uint256 price, int256 repDelta) internal {
        WorkerProfile storage w = workers[worker];
        w.completed += 1;
        w.totalEarned += price;
        w.reputation += repDelta;
        emit ReputationUpdated(worker, w.reputation, w.completed, w.failed);
    }

    function _penaliseWorker(address worker, int256 repDelta) internal {
        WorkerProfile storage w = workers[worker];
        w.failed += 1;
        w.reputation += repDelta;
        emit ReputationUpdated(worker, w.reputation, w.completed, w.failed);
    }
}
