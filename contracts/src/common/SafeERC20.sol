// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "./IERC20.sol";

/// Minimal safe-transfer helpers: revert loudly when the token returns false.
/// Arc's canonical USDC (0x3600...0000) returns bool, but a production stack
/// must not assume every token it touches does.
library SafeERC20 {
    function safeTransfer(IERC20 token, address to, uint256 value) internal {
        bool ok = token.transfer(to, value);
        require(ok, "TRANSFER_FAILED");
    }

    function safeTransferFrom(IERC20 token, address from, address to, uint256 value) internal {
        bool ok = token.transferFrom(from, to, value);
        require(ok, "TRANSFER_FROM_FAILED");
    }
}
