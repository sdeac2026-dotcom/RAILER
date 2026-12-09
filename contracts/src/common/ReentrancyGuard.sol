// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

contract ReentrancyGuard {
    uint256 private _status;

    modifier nonReentrant() {
        require(_status != 1, "REENTRANT");
        _status = 1;
        _;
        _status = 0;
    }
}
