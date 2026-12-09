// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "./common/IERC20.sol";
import {Ownable} from "./common/Ownable.sol";
import {ReentrancyGuard} from "./common/ReentrancyGuard.sol";
import {SafeERC20} from "./common/SafeERC20.sol";

/// Institutional settlement escrow: the payer locks USDC against a reference id;
/// the payee confirms fulfilment (funds release instantly); before confirmation
/// the payer may revoke after expiry (funds return).
contract SettlementEscrow is Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;
    IERC20 public immutable usdc;

    enum State { Open, Released, Refunded }

    struct Trade {
        address payer;
        address payee;
        uint256 amount;
        uint64 expiry;
        State state;
    }

    mapping(bytes32 => Trade) public trades;

    event EscrowCreated(bytes32 indexed ref, address indexed payer, address indexed payee, uint256 amount, uint64 expiry);
    event EscrowReleased(bytes32 indexed ref, address indexed payee, uint256 amount);
    event EscrowRevoked(bytes32 indexed ref, address indexed payer, uint256 amount);

    constructor(address usdc_, address owner_) Ownable(owner_) {
        require(usdc_ != address(0), "ZERO_USDC");
        usdc = IERC20(usdc_);
    }

    function create(bytes32 ref, address payee, uint256 amount, uint64 ttlSeconds)
        external nonReentrant
    {
        Trade storage t = trades[ref];
        require(t.payer == address(0), "REF_EXISTS");
        require(amount > 0, "ZERO");
        require(payee != address(0), "ZERO_ADDR");
        require(ttlSeconds > 0, "ZERO_TTL");
        usdc.safeTransferFrom(msg.sender, address(this), amount);
        uint64 expiry = uint64(block.timestamp) + ttlSeconds;
        trades[ref] = Trade({ payer: msg.sender, payee: payee, amount: amount, expiry: expiry, state: State.Open });
        emit EscrowCreated(ref, msg.sender, payee, amount, expiry);
    }

    function confirm(bytes32 ref) external nonReentrant {
        Trade storage t = trades[ref];
        require(t.state == State.Open, "NOT_OPEN");
        require(msg.sender == t.payee, "NOT_PAYEE");
        t.state = State.Released;
        usdc.safeTransfer(t.payee, t.amount);
        emit EscrowReleased(ref, t.payee, t.amount);
    }

    function revoke(bytes32 ref) external nonReentrant {
        Trade storage t = trades[ref];
        require(t.state == State.Open, "NOT_OPEN");
        require(msg.sender == t.payer, "NOT_PAYER");
        require(block.timestamp > t.expiry, "TOO_EARLY");
        t.state = State.Refunded;
        usdc.safeTransfer(t.payer, t.amount);
        emit EscrowRevoked(ref, t.payer, t.amount);
    }
}
