#pragma once
// RAILER matching engine — price-time priority order book (header-only).
// RAII only: STL containers, no raw new/delete, no manual lifetime management.
#include <algorithm>
#include <cstdint>
#include <deque>
#include <functional>
#include <map>
#include <unordered_map>

namespace railer {

enum class Side : std::uint8_t { Buy, Sell };

struct Order {
    std::uint64_t id;
    Side side;
    double price;
    std::uint64_t qty;
};

struct Trade {
    std::uint64_t taker;
    std::uint64_t maker;
    double price;
    std::uint64_t qty;
};

class OrderBook {
public:
    using TradeCb = std::function<void(const Trade&)>;

    /// Adds an order and returns its id. A crossing order executes immediately:
    /// taker = incoming order, maker = resting order, trades print at the maker
    /// (resting) price. Unfilled remainder rests at the back of its price level
    /// (price-time priority: earlier orders sit at the front).
    std::uint64_t add(Side side, double price, std::uint64_t qty, TradeCb cb = nullptr) {
        const std::uint64_t id = next_id_++;
        if (side == Side::Buy) {
            bids_[price].push_back(Order{id, side, price, qty});
        } else {
            asks_[price].push_back(Order{id, side, price, qty});
        }
        meta_[id] = {price, side};
        match(cb);
        return id;
    }

    bool cancel(std::uint64_t id) {
        auto it = meta_.find(id);
        if (it == meta_.end()) return false;
        const double price = it->second.price;
        const bool removed = it->second.side == Side::Buy
            ? erase_from(bids_, price, id)
            : erase_from(asks_, price, id);
        meta_.erase(it);
        return removed;
    }

    bool best_bid(double* out) const {
        if (bids_.empty()) return false;
        *out = bids_.begin()->first;
        return true;
    }

    bool best_ask(double* out) const {
        if (asks_.empty()) return false;
        *out = asks_.begin()->first;
        return true;
    }

    std::size_t depth() const { return meta_.size(); }

private:
    struct Meta { double price; Side side; };

    template <typename BookT>
    static bool erase_from(BookT& book, double price, std::uint64_t id) {
        auto lit = book.find(price);
        if (lit == book.end()) return false;
        auto& q = lit->second;
        for (auto qit = q.begin(); qit != q.end(); ++qit) {
            if (qit->id == id) {
                q.erase(qit);
                if (q.empty()) book.erase(lit);
                return true;
            }
        }
        return false;
    }

    void match(TradeCb cb) {
        while (true) {
            if (bids_.empty() || asks_.empty()) return;
            auto bit = bids_.begin();
            auto ait = asks_.begin();
            if (bit->first < ait->first) return; // no cross

            auto& level = bit->second;
            Order& taker = level.back(); // incoming order rests at the back
            while (taker.qty > 0) {
                if (ait->second.empty()) {
                    asks_.erase(ait);
                    break;
                }
                Order& maker = ait->second.front();
                const std::uint64_t fill = std::min(taker.qty, maker.qty);
                taker.qty -= fill;
                maker.qty -= fill;
                if (cb) cb(Trade{taker.id, maker.id, maker.price, fill});
                if (maker.qty == 0) {
                    meta_.erase(maker.id);
                    ait->second.pop_front();
                }
                if (taker.qty == 0) break;
            }
            if (taker.qty == 0) {
                meta_.erase(taker.id);
                level.pop_back();
                if (level.empty()) bids_.erase(bit);
            }
            // loop restarts with fresh begin() iterators
        }
    }

    std::map<double, std::deque<Order>, std::greater<double>> bids_; // best (highest) first
    std::map<double, std::deque<Order>> asks_;                       // best (lowest) first
    std::unordered_map<std::uint64_t, Meta> meta_;
    std::uint64_t next_id_ = 1;
};

} // namespace railer
