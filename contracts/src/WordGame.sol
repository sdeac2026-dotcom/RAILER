// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "./common/IERC20.sol";
import {Ownable} from "./common/Ownable.sol";
import {ReentrancyGuard} from "./common/ReentrancyGuard.sol";
import {SafeERC20} from "./common/SafeERC20.sol";
import {MerkleProof} from "./common/MerkleProof.sol";

/// On-chain word game: the sponsor publishes a letter set plus the Merkle root
/// of the allowed dictionary; players submit a word with a proof. The contract
/// checks (1) dictionary membership and (2) that the word only uses puzzle
/// letters. Valid words are paid instantly from the puzzle fund.
contract WordGame is Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;
    IERC20 public immutable usdc;
    address public operator;

    struct Puzzle {
        string letters;
        bytes32 dictRoot;
        uint256 reward;
        uint256 maxWinners;
        uint64 deadline;
        uint256 funded;
        uint256 winners;
        uint256 paidOut;
        bool open;
    }

    mapping(uint256 => Puzzle) public puzzles;

    /// Struct-returning view (the auto-getter returns a raw tuple).
    function getPuzzle(uint256 puzzleId) external view returns (Puzzle memory) {
        return puzzles[puzzleId];
    }

    event PuzzleOpened(
        uint256 indexed puzzleId, string letters, bytes32 dictRoot,
        uint256 reward, uint256 maxWinners, uint64 deadline, uint256 funded
    );
    event WordSubmitted(uint256 indexed puzzleId, address indexed player, string word, bool valid);
    event Payout(uint256 indexed puzzleId, address indexed player, uint256 amount);
    event OperatorChanged(address indexed oldOperator, address indexed newOperator);
    event PuzzleClosed(uint256 indexed puzzleId, uint256 refunded);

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

    function openPuzzle(
        uint256 puzzleId,
        string calldata letters,
        bytes32 dictRoot,
        uint256 reward,
        uint256 maxWinners,
        uint64 deadline,
        uint256 fundTotal
    ) external onlyOperator {
        Puzzle storage p = puzzles[puzzleId];
        require(!p.open, "EXISTS");
        require(reward > 0 && maxWinners > 0, "BAD_PARAMS");
        require(fundTotal >= reward * maxWinners, "UNDERFUNDED");
        require(deadline > block.timestamp, "BAD_DEADLINE");
        usdc.safeTransferFrom(msg.sender, address(this), fundTotal);
        puzzles[puzzleId] = Puzzle({
            letters: letters, dictRoot: dictRoot,
            reward: reward, maxWinners: maxWinners,
            deadline: deadline, funded: fundTotal,
            winners: 0, paidOut: 0, open: true
        });
        emit PuzzleOpened(puzzleId, letters, dictRoot, reward, maxWinners, deadline, fundTotal);
    }

    function submit(uint256 puzzleId, string calldata word, bytes32[] calldata proof)
        external nonReentrant
    {
        Puzzle storage p = puzzles[puzzleId];
        require(p.open, "NOT_OPEN");
        require(block.timestamp <= p.deadline, "EXPIRED");
        require(p.winners < p.maxWinners, "FULL");
        bool inDict = MerkleProof.verify(proof, p.dictRoot, keccak256(bytes(word)));
        bool fits = _lettersFit(word, p.letters);
        bool valid = inDict && fits;
        emit WordSubmitted(puzzleId, msg.sender, word, valid);
        if (valid) {
            p.winners += 1;
            p.paidOut += p.reward;
            usdc.safeTransfer(msg.sender, p.reward);
            emit Payout(puzzleId, msg.sender, p.reward);
        }
    }

    /// Refund the unallocated remainder once the puzzle has expired.
    function closePuzzle(uint256 puzzleId) external onlyOperator {
        Puzzle storage p = puzzles[puzzleId];
        require(p.open, "NOT_OPEN");
        require(block.timestamp > p.deadline, "ACTIVE");
        p.open = false;
        uint256 rest = p.funded - p.paidOut;
        if (rest > 0) usdc.safeTransfer(operator, rest);
        emit PuzzleClosed(puzzleId, rest);
    }

    /// Every letter of `word` must appear no more often than in `letters`
    /// (case-insensitive, a-z only; anything else rejects the word).
    function _lettersFit(string calldata word, string memory letters)
        internal pure returns (bool)
    {
        uint256[26] memory have;
        bytes memory lb = bytes(letters);
        for (uint256 i = 0; i < lb.length; i++) {
            uint8 c = _lower(lb[i]);
            if (c == 255) return false;
            have[c] += 1;
        }
        bytes memory wb = bytes(word);
        uint256[26] memory used;
        for (uint256 i = 0; i < wb.length; i++) {
            uint8 c = _lower(wb[i]);
            if (c == 255) return false;
            used[c] += 1;
            if (used[c] > have[c]) return false;
        }
        return true;
    }

    function _lower(bytes1 ch) internal pure returns (uint8) {
        if (ch >= 0x41 && ch <= 0x5A) return uint8(ch) - 0x41; // A-Z
        if (ch >= 0x61 && ch <= 0x7A) return uint8(ch) - 0x61; // a-z
        return 255;
    }
}
