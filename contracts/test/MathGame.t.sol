// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {MathGame} from "../src/MathGame.sol";
import {MockUSDC} from "./mocks/MockUSDC.sol";

contract MathGameTest is Test {
    MockUSDC usdc;
    MathGame game;
    address operator = address(this);
    address p1 = address(0xB1);
    address p2 = address(0xB2);
    address p3 = address(0xB3);

    function setUp() external {
        usdc = new MockUSDC();
        game = new MathGame(address(usdc), operator, operator);
        usdc.mint(operator, 100e6);
    }

    function _open() internal {
        usdc.approve(address(game), 30e6);
        game.openRound(
            1, 6, 7, MathGame.Op.Add, 10e6, 2,
            uint64(block.timestamp + 1 days), 30e6
        );
    }

    function test_correct_answer_is_paid() external {
        _open();
        uint256 before = usdc.balanceOf(p1);
        vm.prank(p1);
        game.submit(1, 13);
        assertEq(usdc.balanceOf(p1) - before, 10e6);
        assertEq(game.getRound(1).winners, 1);
        assertEq(game.getRound(1).paidOut, 10e6);
    }

    function test_wrong_answer_not_paid() external {
        _open();
        vm.prank(p1);
        game.submit(1, 42);
        assertEq(usdc.balanceOf(p1), 0);
        assertEq(game.getRound(1).winners, 0);
    }

    function test_max_winners_cap() external {
        _open();
        vm.startPrank(p1);
        game.submit(1, 13);
        vm.stopPrank();
        vm.startPrank(p2);
        game.submit(1, 13);
        vm.stopPrank();
        vm.startPrank(p3);
        vm.expectRevert(bytes("FULL"));
        game.submit(1, 13);
        vm.stopPrank();
    }

    function test_expired_round_rejects() external {
        _open();
        vm.warp(block.timestamp + 2 days);
        vm.prank(p1);
        vm.expectRevert(bytes("EXPIRED"));
        game.submit(1, 13);
    }

    function test_close_refunds_remainder() external {
        _open();
        vm.startPrank(p1);
        game.submit(1, 13); // one winner paid
        vm.stopPrank();
        vm.warp(block.timestamp + 2 days);
        uint256 before = usdc.balanceOf(operator);
        game.closeRound(1);
        assertEq(usdc.balanceOf(operator) - before, 20e6); // 30 funded - 10 paid
        assertFalse(game.getRound(1).open);
    }

    function test_sub_requires_nonnegative_result() external {
        usdc.approve(address(game), 30e6);
        vm.expectRevert(bytes("NEGATIVE"));
        game.openRound(2, 5, 9, MathGame.Op.Sub, 10e6, 2, uint64(block.timestamp + 1 days), 30e6);
    }
}
