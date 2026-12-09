// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "./common/IERC20.sol";
import {Ownable} from "./common/Ownable.sol";
import {ReentrancyGuard} from "./common/ReentrancyGuard.sol";
import {SafeERC20} from "./common/SafeERC20.sol";

/// On-chain math game: the operator opens a round (a OP b) with upfront funding;
/// players submit answers; correct answers are paid from the round fund in the
/// same transaction. Deadlines and winner caps are enforced by the contract.
contract MathGame is Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;
    IERC20 public immutable usdc;
    address public operator;

    enum Op { Add, Sub, Mul }

    struct Round {
        uint256 a;
        uint256 b;
        Op op;
        uint256 rewardPerWinner;
        uint256 maxWinners;
        uint64 deadline;
        uint256 funded;
        uint256 winners;
        uint256 paidOut;
        bool open;
    }

    mapping(uint256 => Round) public rounds;

    /// Struct-returning view (the auto-getter returns a raw tuple).
    function getRound(uint256 roundId) external view returns (Round memory) {
        return rounds[roundId];
    }

    event RoundOpened(
        uint256 indexed roundId, uint256 a, uint256 b, Op op,
        uint256 rewardPerWinner, uint256 maxWinners, uint64 deadline, uint256 funded
    );
    event AnswerSubmitted(uint256 indexed roundId, address indexed player, uint256 answer, bool correct);
    event Payout(uint256 indexed roundId, address indexed player, uint256 amount);
    event OperatorChanged(address indexed oldOperator, address indexed newOperator);
    event RoundClosed(uint256 indexed roundId, uint256 refunded);

    modifier onlyOperator() {
        require(msg.sender == operator, "NOT_OPERATOR");
        _;
    }

    constructor(address usdc_, address owner_, address operator_) Ownable(owner_) {
        require(usdc_ != address(0), "ZERO_USDC");
        usdc = IERC20(usdc_);
        operator = operator_;
    }

    function setOperator(address newOperator) external onlyOwner {
        require(newOperator != address(0), "ZERO_ADDR");
        emit OperatorChanged(operator, newOperator);
        operator = newOperator;
    }

    function openRound(
        uint256 roundId,
        uint256 a,
        uint256 b,
        Op op,
        uint256 rewardPerWinner,
        uint256 maxWinners,
        uint64 deadline,
        uint256 fundTotal
    ) external onlyOperator {
        Round storage r = rounds[roundId];
        require(!r.open, "EXISTS");
        require(rewardPerWinner > 0 && maxWinners > 0, "BAD_PARAMS");
        require(fundTotal >= rewardPerWinner * maxWinners, "UNDERFUNDED");
        require(deadline > block.timestamp, "BAD_DEADLINE");
        _apply(a, b, op); // rejects unsolvable rounds (Sub underflow) at open time
        usdc.safeTransferFrom(msg.sender, address(this), fundTotal);
        rounds[roundId] = Round({
            a: a, b: b, op: op,
            rewardPerWinner: rewardPerWinner, maxWinners: maxWinners,
            deadline: deadline, funded: fundTotal,
            winners: 0, paidOut: 0, open: true
        });
        emit RoundOpened(roundId, a, b, op, rewardPerWinner, maxWinners, deadline, fundTotal);
    }

    function submit(uint256 roundId, uint256 answer) external nonReentrant {
        Round storage r = rounds[roundId];
        require(r.open, "NOT_OPEN");
        require(block.timestamp <= r.deadline, "EXPIRED");
        require(r.winners < r.maxWinners, "FULL");
        bool correct = answer == _apply(r.a, r.b, r.op);
        emit AnswerSubmitted(roundId, msg.sender, answer, correct);
        if (correct) {
            r.winners += 1;
            r.paidOut += r.rewardPerWinner;
            usdc.safeTransfer(msg.sender, r.rewardPerWinner);
            emit Payout(roundId, msg.sender, r.rewardPerWinner);
        }
    }

    /// Refund the unallocated remainder once the round has expired.
    function closeRound(uint256 roundId) external onlyOperator {
        Round storage r = rounds[roundId];
        require(r.open, "NOT_OPEN");
        require(block.timestamp > r.deadline, "ACTIVE");
        r.open = false;
        uint256 rest = r.funded - r.paidOut;
        if (rest > 0) usdc.safeTransfer(operator, rest);
        emit RoundClosed(roundId, rest);
    }

    function _apply(uint256 a, uint256 b, Op op) internal pure returns (uint256) {
        if (op == Op.Add) return a + b;
        if (op == Op.Sub) {
            require(a >= b, "NEGATIVE");
            return a - b;
        }
        return a * b;
    }
}
