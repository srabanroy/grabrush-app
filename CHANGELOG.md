# Changelog

What changed, why, and what to check before merging. Newest first. How each feature works day to day is in the [README](README.md).

## December 30, 2026 (branch `nizar/new-features`)

Built on `main` at `536d7ce`, after the split into `api` and `web`.

### Check before merging or deploying

- **Stores start paying commission.** It was 0% and is now 5% or $1 per order, whichever is more. It applies to every payout created
  after the update, including for orders placed before it. A rate already saved by an admin, or a store's own rate, stays, and the
  $1 minimum is added to it. A store with its own rate of 0% pays nothing. To launch without commission, set
  `COMMISSION_PERCENT=0` and `COMMISSION_MINIMUM=0` first.
- **Dine-in prices can go up.** Items with a service charge under 10% are raised to 10% when the API starts. This can't be undone
  automatically.
- **The database updates itself** when the API starts. Nothing is removed. The new table and columns are listed below.

### Added

**Tap to Pickup.** During the pickup window the customer gets a green button and slides a bar at the counter to confirm. The order is
marked as picked up, the time is saved as proof, and the store is told. Not used for dine-in.
Files: `web/public/pickup.js`, `api/src/orders.js`.

**Star ratings.** After pickup, 1 to 5 stars for pickup, quality and quantity, each on its own, or skip. Dine-in orders are rated on
service instead of pickup. Customers see a store's average once 5 orders are rated. There are no written comments.
Files: `web/public/rating.js`, `api/src/orders.js`, `api/src/listings.js`.

**Customer dashboard**, at the top of `/account`: money saved, next pickup, credit, invite link and recent orders.
Files: `web/public/account.js`, `api/src/insights.js`.

**Store insights**, at `/vendor/insights`: sales by day, best sellers, busiest hours, rating, and earnings after commission.
Files: `web/public/vendor-insights.html`, `api/src/insights.js`.

**Admin dashboard**, the first page of the back office: sales, GrabRush's income, orders, customers, top stores and what needs
attention, for today, 7 or 30 days. Support staff see it without the money.
Files: `web/public/admin.js`, `api/src/insights.js`.

**`npm run demo:watch`** runs the demo and restarts it when the code changes. The demo also reads `api/.env` now.

### Changed

**Commission** is 5% or $1 per order, whichever is more, and comes out of the store's payout. Customers pay the same.

- An order here is everything a customer buys from one store in one checkout. Three $3 items from one store cost it $1, not $3.
- It is worked out after refunds, and is never more than the order itself.
- Items picked up on different days share one minimum. If an item is refunded after the payout, the extra commission goes back to
  the store in a later payout.
- Admins change both numbers under Payouts, Change commission. The activity log keeps who changed them. Past payouts keep their terms.

Files: `api/src/commission.js`, `api/src/settlements.js`.

**Dine-in service charge** is now at least 10% of the discounted price. Stores can set up to 50%.

**`/profile`** now opens `/account`, which replaces it.

### Fixed

- The store's Payouts page (`/vendor/payouts`) gave an error after the split into `api` and `web`.

### Removed

- `web/public/profile.html` and `GET /api/profile-data`, replaced by the customer dashboard.

### New API routes

| Route | Who | What |
| --- | --- | --- |
| `POST /api/orders/:id/pickup` | Customer | Confirms pickup |
| `POST /api/orders/:id/rating` | Customer | Rates a picked-up order |
| `GET /api/dashboard` | Customer | Customer dashboard |
| `GET /vendor/insights/data?days=7` | Store | Store insights, 7 or 30 days |
| `GET /admin/api/insights?days=7` | Staff | Admin dashboard, 1, 7 or 30 days |

`PUT /admin/api/commission` now also takes `minimum`, in dollars.

### Database

| Table | Added |
| --- | --- |
| `ratings` | New table, one row per rated order |
| `orders` | `original_price`, `picked_up_at` |
| `settlements` | `commission_minimum` |
| `settlement_items` | `commission` |

### Settings

| Setting | Default |
| --- | --- |
| `COMMISSION_PERCENT` | `5` (was `0`) |
| `COMMISSION_MINIMUM` | `1` (new) |

`minServicePercent` (10), `minRatingsShown` (5) and `lowRating` (3.5) are in `api/src/config.js`.

### Tests

83 tests in `api/test` pass. New ones cover pickup, ratings, the dine-in minimum, the three dashboards and commission.
