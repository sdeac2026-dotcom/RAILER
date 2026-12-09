// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {WordGame} from "../src/WordGame.sol";
import {MockUSDC} from "./mocks/MockUSDC.sol";

contract WordGameTest is Test {
    MockUSDC usdc;
    WordGame game;
    address operator = address(this);
    address player = address(0xB7);

    // dictionary = { "arc", "rail" } — a 2-leaf Merkle tree
    bytes32 leafArc;
    bytes32 leafRail;
    bytes32 root;
    bytes32[] proofForArc;
    bytes32[] proofForRail;

    function setUp() external {
        usdc = new MockUSDC();
        game = new WordGame(address(usdc), operator, operator);
        usdc.mint(operator, 100e6);

        leafArc = keccak256(bytes("arc"));
        leafRail = keccak256(bytes("rail"));
        root = _pair(leafArc, leafRail);

        proofForArc = new bytes32[](1);
        proofForArc[0] = leafRail;
        proofForRail = new bytes32[](1);
        proofForRail[0] = leafArc;
    }

    function _pair(bytes32 a, bytes32 b) internal pure returns (bytes32) {
        return a < b ? keccak256(abi.encodePacked(a, b)) : keccak256(abi.encodePacked(b, a));
    }

    /// letters = l,a,e,r,x,i,c — enough for "arc" and "rail", not for "railer".
    function _open() internal {
        usdc.approve(address(game), 40e6);
        game.openPuzzle(
            7, "laerxic", root, 20e6, 2,
            uint64(block.timestamp + 1 days), 40e6
        );
    }

    function test_valid_word_is_paid() external {
        _open();
        uint256 before = usdc.balanceOf(player);
        vm.prank(player);
        game.submit(7, "arc", proofForArc);
        assertEq(usdc.balanceOf(player) - before, 20e6);
        assertEq(game.getPuzzle(7).winners, 1);
    }

    function test_wrong_proof_not_paid() external {
        _open();
        vm.prank(player);
        game.submit(7, "arc", proofForRail); // proof belongs to the other leaf
        assertEq(usdc.balanceOf(player), 0);
    }

    function test_word_not_in_dictionary_not_paid() external {
        _open();
        vm.prank(player);
        game.submit(7, "railer", proofForRail); // leaf mismatch AND letters run out of r
        assertEq(usdc.balanceOf(player), 0);
    }

    function test_expired_puzzle_rejects() external {
        _open();
        vm.warp(block.timestamp + 2 days);
        vm.prank(player);
        vm.expectRevert("EXPIRED");
        game.submit(7, "arc", proofForArc);
    }

    function test_close_refunds_remainder() external {
        _open();
        vm.prank(player);
        game.submit(7, "arc", proofForArc); // one winner paid
        vm.warp(block.timestamp + 2 days);
        uint256 before = usdc.balanceOf(operator);
        game.closePuzzle(7);
        assertEq(usdc.balanceOf(operator) - before, 20e6); // 40 funded - 20 paid
        assertFalse(game.getPuzzle(7).open);
    }
}
