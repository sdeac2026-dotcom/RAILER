// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {StakingVault} from "../src/StakingVault.sol";
import {MockUSDC} from "./mocks/MockUSDC.sol";

contract StakingVaultTest is Test {
    MockUSDC usdc;
    StakingVault vault;
    address alice = address(0xA11);
    address bob = address(0xB0B);

    function setUp() external {
        usdc = new MockUSDC();
        vault = new StakingVault(address(usdc), address(this), address(this));
        usdc.mint(alice, 1_000e6);
        usdc.mint(bob, 1_000e6);
        usdc.mint(address(this), 10_000e6); // yield distributor funds
    }

    function test_deposit_issues_shares_one_to_one() external {
        vm.startPrank(alice);
        usdc.approve(address(vault), 100e6);
        uint256 s = vault.deposit(100e6);
        vm.stopPrank();
        assertEq(s, 100e6);
        assertEq(vault.shares(alice), 100e6);
        assertEq(usdc.balanceOf(address(vault)), 100e6);
    }

    function test_yield_raises_share_price() external {
        vm.startPrank(alice);
        usdc.approve(address(vault), 100e6);
        vault.deposit(100e6);
        vm.stopPrank();

        // distributor registers +100% yield on the pool
        usdc.approve(address(vault), 100e6);
        vault.registerYield(100e6);

        // bob deposits the same amount but gets half the shares
        vm.startPrank(bob);
        usdc.approve(address(vault), 100e6);
        uint256 sBob = vault.deposit(100e6);
        vm.stopPrank();
        assertEq(sBob, 50e6);

        // alice's original shares are now worth double
        vm.startPrank(alice);
        uint256 out = vault.withdraw(100e6);
        vm.stopPrank();
        assertEq(out, 200e6);
        assertEq(vault.sharePrice(), 2e18);
    }

    function test_withdraw_reverts_over_balance() external {
        vm.startPrank(alice);
        usdc.approve(address(vault), 100e6);
        vault.deposit(100e6);
        vm.stopPrank();

        vm.startPrank(alice);
        vm.expectRevert("BAD_SHARES");
        vault.withdraw(101e6);
        vm.stopPrank();
    }

    function test_only_distributor_registers_yield() external {
        vm.prank(alice);
        vm.expectRevert("NOT_DISTRIBUTOR");
        vault.registerYield(1e6);
    }
}
