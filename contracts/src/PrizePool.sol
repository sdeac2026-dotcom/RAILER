// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "./common/IERC20.sol";
import {Ownable} from "./common/Ownable.sol";
import {SafeERC20} from "./common/SafeERC20.sol";

/// Public prize pool: anyone can contribute; the operator earmarks round budgets
/// and awards winners from the pool. Unearmarked balance stays for future rounds.
contract PrizePool is Ownable {
    using SafeERC20 for IERC20;
    IERC20 public immutable usdc;
    address public operator;

    uint256 public poolTotal; // unearmarked balance
    mapping(uint256 => uint256) public roundBudget; // roundId => earmarked
    mapping(uint256 => bool) public roundClosed;

    event Contributed(address indexed sponsor, uint256 amount, uint256 poolTotal);
    event RoundOpened(uint256 indexed roundId, uint256 budget);
    event Awarded(uint256 indexed roundId, address indexed winner, uint256 amount);
    event RoundClosed(uint256 indexed roundId, uint256 returnedToPool);
    event OperatorChanged(address oldOperator, address newOperator);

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
        emit OperatorChanged(operator, newOperator);
        operator = newOperator;
    }

    function contribute(uint256 amount) external {
        require(amount > 0, "ZERO");
        usdc.safeTransferFrom(msg.sender, address(this), amount);
        poolTotal += amount;
        emit Contributed(msg.sender, amount, poolTotal);
    }

    function openRound(uint256 roundId, uint256 budget) external onlyOperator {
        require(!roundClosed[roundId], "CLOSED");
        require(roundBudget[roundId] == 0, "ALREADY_OPEN");
        require(budget <= poolTotal, "OVER_POOL");
        poolTotal -= budget;
        roundBudget[roundId] = budget;
        emit RoundOpened(roundId, budget);
    }

    function award(uint256 roundId, address[] calldata winners, uint256[] calldata amounts)
        external onlyOperator
    {
        require(!roundClosed[roundId], "CLOSED");
        require(winners.length == amounts.length, "LEN_MISMATCH");
        uint256 budget = roundBudget[roundId];
        uint256 paid;
        for (uint256 i = 0; i < winners.length; i++) {
            uint256 a = amounts[i];
            require(a > 0, "ZERO");
            paid += a; // overflow-checked in 0.8.x
            require(paid <= budget, "OVER_BUDGET");
            usdc.safeTransfer(winners[i], a);
            emit Awarded(roundId, winners[i], a);
        }
        roundBudget[roundId] = budget - paid;
    }

    function closeRound(uint256 roundId) external onlyOperator {
        require(!roundClosed[roundId], "CLOSED");
        uint256 rest = roundBudget[roundId];
        roundClosed[roundId] = true;
        roundBudget[roundId] = 0;
        poolTotal += rest;
        emit RoundClosed(roundId, rest);
    }
}
