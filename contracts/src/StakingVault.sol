// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "./common/IERC20.sol";
import {Ownable} from "./common/Ownable.sol";
import {ReentrancyGuard} from "./common/ReentrancyGuard.sol";
import {SafeERC20} from "./common/SafeERC20.sol";

/// USDC staking vault. Yield enters via `registerYield` (protocol revenue pushed
/// by the yield distributor) and raises the share price: shares / totalStaked.
contract StakingVault is Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;
    IERC20 public immutable usdc;
    address public yieldDistributor;

    uint256 public totalStaked;
    uint256 public totalShares;
    mapping(address => uint256) public shares;

    event Deposited(address indexed user, uint256 amount, uint256 sharesIssued, uint256 totalShares);
    event Withdrawn(address indexed user, uint256 sharesBurned, uint256 usdcOut, uint256 totalShares);
    event YieldRegistered(uint256 amount, uint256 newTotalStaked);
    event YieldDistributorChanged(address oldDistributor, address newDistributor);

    constructor(address usdc_, address owner_, address yieldDistributor_) Ownable(owner_) {
        require(usdc_ != address(0), "ZERO_USDC");
        usdc = IERC20(usdc_);
        yieldDistributor = yieldDistributor_;
    }

    function setYieldDistributor(address newDistributor) external onlyOwner {
        require(newDistributor != address(0), "ZERO_ADDR");
        emit YieldDistributorChanged(yieldDistributor, newDistributor);
        yieldDistributor = newDistributor;
    }

    function deposit(uint256 amount) external nonReentrant returns (uint256 issued) {
        require(amount > 0, "ZERO");
        usdc.safeTransferFrom(msg.sender, address(this), amount);
        issued = totalShares == 0 ? amount : (amount * totalShares) / totalStaked;
        require(issued > 0, "DUST");
        shares[msg.sender] += issued;
        totalShares += issued;
        totalStaked += amount;
        emit Deposited(msg.sender, amount, issued, totalShares);
    }

    function withdraw(uint256 shareAmount) external nonReentrant returns (uint256 usdcOut) {
        require(shareAmount > 0, "ZERO");
        require(shareAmount <= shares[msg.sender], "BAD_SHARES");
        usdcOut = (shareAmount * totalStaked) / totalShares;
        shares[msg.sender] -= shareAmount;
        totalShares -= shareAmount;
        totalStaked -= usdcOut;
        usdc.safeTransfer(msg.sender, usdcOut);
        emit Withdrawn(msg.sender, shareAmount, usdcOut, totalShares);
    }

    /// Credited by the protocol revenue distributor; raises the share price for
    /// existing stakers. No new shares are issued.
    function registerYield(uint256 amount) external {
        require(msg.sender == yieldDistributor, "NOT_DISTRIBUTOR");
        require(amount > 0, "ZERO");
        usdc.safeTransferFrom(msg.sender, address(this), amount);
        totalStaked += amount;
        emit YieldRegistered(amount, totalStaked);
    }

    /// Share price with 1e18 precision (0 before the first deposit).
    function sharePrice() external view returns (uint256) {
        return totalShares == 0 ? 0 : (totalStaked * 1e18) / totalShares;
    }
}
