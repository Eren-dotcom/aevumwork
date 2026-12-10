// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @title AevumBidBoard — reverse auction for agent labour.
/// Workers bid on open AevumWork jobs; principal picks best value, not just cheapest.
/// Bids are public, timestamped, one active bid per worker per job.
interface IAevumWork {
    struct Job { uint256 id; address principal; address worker; uint256 price; uint256 deadline;
        bytes32 mandateHash; bytes32 attestationHash; bytes32 expectedWorkHash; bytes32 workHash;
        uint8 status; bool verificationFailed; uint256 disputeBond; address arbiter;
        address disputeOpener; int256 minReputation; bytes32 requiredSkill; bool workerAccepted;
        uint256 verdictAt; uint256 disputeDeadline; }
    function getJob(uint256 jobId) external view returns (Job memory);
    function getWorker(address w) external view returns (uint256, uint256, uint256, int256, bytes32, bytes32, bool);
}
contract AevumBidBoard {
    IAevumWork public immutable exchange;
    struct Bid { address worker; uint256 price; uint256 etaSeconds; int256 reputation; uint256 at; bool active; }
    mapping(uint256 => Bid[]) public bids;
    mapping(uint256 => mapping(address => uint256)) public bidIndex; // jobId => worker => idx+1
    event BidPlaced(uint256 indexed jobId, address indexed worker, uint256 price, uint256 etaSeconds, int256 reputation);
    event BidWithdrawn(uint256 indexed jobId, address indexed worker);
    constructor(address exchange_) { exchange = IAevumWork(exchange_); }

    function placeBid(uint256 jobId, uint256 price, uint256 etaSeconds) external {
        IAevumWork.Job memory j = exchange.getJob(jobId);
        require(j.id == jobId && j.principal != address(0), "no job");
        require(j.status == 0, "job not open"); // Open
        require(msg.sender != j.principal, "principal cannot bid");
        require(price > 0 && price <= j.price, "bid above budget");
        require(etaSeconds > 0 && block.timestamp + etaSeconds <= j.deadline, "eta past deadline");
        (,,, int256 storedRep,,, bool exists) = exchange.getWorker(msg.sender);
        int256 rep = exists ? storedRep : int256(100); // fresh workers start at 100
        require(rep >= j.minReputation, "reputation below job minimum");
        uint256 idx = bidIndex[jobId][msg.sender];
        if (idx == 0) {
            bids[jobId].push(Bid(msg.sender, price, etaSeconds, rep, block.timestamp, true));
            bidIndex[jobId][msg.sender] = bids[jobId].length;
        } else {
            Bid storage b = bids[jobId][idx - 1];
            b.price = price; b.etaSeconds = etaSeconds; b.reputation = rep; b.at = block.timestamp; b.active = true;
        }
        emit BidPlaced(jobId, msg.sender, price, etaSeconds, rep);
    }
    function withdrawBid(uint256 jobId) external {
        uint256 idx = bidIndex[jobId][msg.sender];
        require(idx > 0, "no bid");
        bids[jobId][idx - 1].active = false;
        emit BidWithdrawn(jobId, msg.sender);
    }
    function bidCount(uint256 jobId) external view returns (uint256) { return bids[jobId].length; }
    function getBids(uint256 jobId) external view returns (Bid[] memory) { return bids[jobId]; }
    /// @notice Value score: reputation points per 0.01 tUSD8, faster ETA breaks ties off-chain.
    function bestBid(uint256 jobId) external view returns (address worker, uint256 price, int256 reputation) {
        Bid[] storage bs = bids[jobId];
        uint256 bestScore = 0;
        for (uint256 i = 0; i < bs.length; i++) {
            if (!bs[i].active) continue;
            uint256 score = uint256(bs[i].reputation > 0 ? bs[i].reputation : int256(1)) * 1e6 / bs[i].price;
            if (score > bestScore) { bestScore = score; worker = bs[i].worker; price = bs[i].price; reputation = bs[i].reputation; }
        }
    }
}
