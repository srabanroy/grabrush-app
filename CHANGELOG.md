# Changelog

What changed, why, and what to check before merging. Newest first. How each feature works day to day is in the [README](README.md).

## January 1, 2027 (branch `user-stories/admin`): pickup PIN

### Check before merging or deploying

- **The phone app must change.** `POST /api/orders/:id/pickup` (Tap to Pickup) now answers 410. Show `pickupPin` from `/api/orders`
  instead. An order is done when its `status` becomes `completed`.
- **Stores can't mark a pickup order as picked up without the PIN any more**, and can't reopen a completed one. Dine-in is unchanged.
- **Support staff can now refund** orders that a customer reported. Before, nobody could from the back office.
- **Added on start-up:** the columns `pickup_pin`, `pin_tries`, `pin_locked_until`, `missed_at`, `problem_at` and `problem_thread_id`
  on `orders`. Open orders get a PIN.

### Added

- **Pickup PIN**, in place of the slide: the customer says a 4-digit PIN and the staff type it on the Orders page.
- **Not collected:** an order without a PIN by the end of its pickup time. No refund, and the store is still paid. Both are told.
- **Report a problem**, for 24 hours after pickup. It reaches the inbox, with the order and a Refund button beside the conversation.
  New business rule: "Time to report a problem".

Files: `api/src/orders.js`, `web/public/pickup.js`, `web/public/vendor-orders.html`, `web/public/admin.js`.

## January 1, 2027 (branch `user-stories/admin`): product photos

### Check before merging or deploying

- **Run `npm ci`.** Two new packages: `sharp` (opens and shrinks photos, needs Node 20.9 or newer) and `fflate` (unzips Excel files).
- **Added on start-up:** the column `products.more_photos` and the table `photo_uploads`.
- **Photos uploaded before this** stay as they are until a store replaces them.

### Added

- **Several photos per product**, up to 8, as uploaded files or web links. The first is the main one. Customers swipe or press an arrow.
- **Product photos page** (`/vendor/product-photos`), and the same photo list in the add and edit forms.
- **Many photos at once**, on that page and on the spreadsheet review screen. Files are matched to products by name, and the vendor
  picks the product for the rest. Publishing waits until every photo has a product or is removed.
- **Spreadsheets can be Excel files** (.xlsx), not only CSV. Several links fit in "Photo links", or in columns named Photo link 2, 3.
- **For the phone app:** listings have `photos`, and products take `photos` (a list). `image_url` and `image_file` still work.

Files: `api/src/uploads.js`, `api/src/productPhotos.js`, `api/src/spreadsheet.js`, `web/public/photos.js`, `web/public/vendor-photos.html`,
`api/test/photos.test.js`.

### Changed

- **Every uploaded photo is opened, shrunk to 1200 pixels at most and saved as a new WebP picture**, store logos and profile pictures
  too. The original file is never kept, so hidden code and the phone's location data are dropped. Animated GIFs become still.
- **Uploaded photos are kept by browsers for a year**, because a photo never changes under the same name.
- **Photos uploaded but not used within a day are deleted.**

### Good to know

- The server never opens photo links. The customer's browser loads them from the other site, so they are not shrunk and the other site
  can change them.

## January 1, 2027 (branch `user-stories/admin`): products from a spreadsheet

Built on the business rules below. No database changes.

### Added

**Upload a spreadsheet** (`/vendor/products/upload`, linked from Products and Add a product), for restaurants and grocery stores.
Vendors download a template, fill it in and upload it. Every row is checked and can be fixed on the page, and nothing is
saved until they press Publish. "Download my products" gives the same file filled in, so quantities, prices and expiry dates can be
changed in bulk: rows with a Product ID update that product, and only the cells that changed. Items the store already lists are
left unticked, so uploading a file twice doesn't add everything again. Limits: 500 rows and 2 MB per file.
Files: `api/src/productImport.js`, `web/public/vendor-product-upload.html`, `web/public/product-upload.js`, `api/test/import.test.js`.

### Changed

**Product rules** moved unchanged from `api/src/vendorRoutes.js` to `api/src/productRules.js`, so the form and the upload share them.

### Good to know

- Times in the file are on the store's clock.
- A downloaded file keeps the quantities of that moment. If items sell before it is uploaded again, the old quantity shows up as a
  change on the review page, such as "Quantity: 5 → 8".

## January 1, 2027 (branch `user-stories/admin`): business rules in the back office

Built on `main` at `7c7b350`.

### Check before merging or deploying

- **Nothing changes until an admin saves a rule.** Every rule starts at the value it has today. Commission and referral rules
  already saved are kept.
- **New column `orders.cancel_hours`**, added on start-up. Orders already placed get 3, the limit they were bought with.
- **Start-up no longer rewrites dine-in service charges.** Items below the minimum are still sold at the minimum, but the
  store's own number stays, so lowering the minimum later works.
- **Removed:** `PUT /admin/api/commission` and `PUT /admin/api/rewards/rules`. `PUT /admin/api/rules` replaces both.
- **The phone app** should read `GET /api/rules` and the new `pickupHours`, `closeToExpiry` and `cancelHours` fields
  instead of fixed numbers such as 24 hours.

### Added

**Business rules page** (`/admin#rules`, admins only): commission, platform fee, referrals, cancelling, pickup, groceries, dine-in,
highest discount, ratings, stock warnings and the hunger donation share. Changes are confirmed first, apply at once, and are kept in the activity
log with the old and new value. Combinations that don't work are refused, such as selling groceries that expire before pickup ends.
Files: `api/src/settings.js`, `api/src/adminRoutes.js`, `web/public/admin.js`, `web/public/admin.css`.

**`GET /api/rules`**: the rules the customer and vendor pages mention. Files: `api/src/generalRoutes.js`.

### Changed

**Customer and vendor pages** show the current rules in place of fixed numbers. Commission and referral rules moved here from
Payouts and Referrals and codes, which now link to the page.

### Still fixed in the code

The late pickup sentence, the 2 AM payout run, and the delivery fee (`DELIVERY_FEE`, 0 because orders are pickup only).

## December 31, 2026 (branch `claude/amazing-fermat-xdzmks`): offers by product type, and a 36-hour expiry cutoff

Built on `main` at `7b60ad5`.

### Check before merging or deploying

- **Groceries now sell until 36 hours before the end of their expiry day**, not 3 days before. `minGroceryExpiryDays` in
  `api/src/config.js` is now `minGroceryExpiryHours`.
- **New column `products.product_type`**, added on start-up. Existing groceries have none until the vendor sets it.
- **The phone app** must send `expiry_date` for each grocery in `POST /vendor/offers` `items`, or it gets a 400.

### Added

**Offers by product type.** Grocery products get a "Product type" ("Whole milk"). The offer form can now discount specific items
(one brand) or every item of a type, any brand. A type offer covers the matching items at the time it is made, and leaves out
items too close to expiry. Discounting a specific grocery asks for its expiry date and saves it to the product.
Files: `api/src/offers.js`, `api/src/vendorRoutes.js`, `api/src/bootstrap.js`, `web/public/vendor-offers.js`,
`web/public/vendor-schedule-offer.html`, `web/public/product-form.js`, `api/scripts/demo.js`.

### Changed

**36-hour expiry cutoff** in place of 3 days. Files: `api/src/listings.js`, `api/src/config.js`, `api/src/vendorRoutes.js`.

## December 30, 2026 (branch `claude/great-curie-g9uhgm`): new referral reward and hunger donations

Built on `main` at `0705aa7`.

### Check before merging or deploying

- **Saved referral rules.** If an admin ever saved referral rules, the saved `referrerReward` and `friendReward` are ignored now,
  and the new `percent` and `orders` start at 10% and 3. Open Referrals and codes and save the rules once to check them.
- **Credit already given stays.** $5 credit given before this change still works until it expires.
- **The phone app must send `donationCause`** (`animal`, `human` or `both`) with a customer sign-up, or it gets a 400.

### Changed

**Referral reward.** No more $5 credit for either person. When a friend someone invited picks up their first order, the inviter
gets a `customer_promos` code `FRIEND<id>` for 10% off 3 orders. Each rewarded friend adds one, up to the cap. Checkout applies it
by itself when no code is given; `promo=none` skips it for one order. Admin codes still have to be entered.
Files: `api/src/referrals.js`, `api/src/orders.js`, `api/src/settings.js`, `api/src/adminRoutes.js`, `web/public/cart.js`,
`web/public/account.js`, `web/public/rewards.html`, `web/public/admin.js`.

### Added

**Hunger donation choice.** `users.donation_cause` (animal, human or both), required for a customer sign-up and changeable on
`/account` (`PUT /api/donation-cause`). Older accounts are asked there. The admin dashboard shows 1% of commission per cause.
Files: `api/src/authRoutes.js`, `api/src/customerRoutes.js`, `api/src/insights.js`, `api/src/adminSchema.js`, `api/src/config.js`,
`web/public/register.html`, `web/public/account.js`, `web/public/admin.js`.

## December 30, 2026 (branch `claude/busy-thompson-c10a1c`): API ready for the phone app

Built on `main` at `6c4818a`. Closes the gaps in issue #3. The web app works as before: it gets the same redirects and its one-day cookie.

### Check before merging or deploying

- **Pick the app's return address.** `APP_RETURN_URL` (default `grabrush://checkout`) is where Stripe sends app customers back to.
  It must match the scheme or universal link the React Native app registers.
- **Email links still open the website.** Sign-up and password-reset links go to web pages. People finish there on the phone,
  then sign in in the app. Universal links can come later.

### Added

**JSON replies for the app.** Sign-up, sign-in, sign-out, forgot and reset password answer in JSON (`{ success, error | message }`)
when the request sends `Accept: application/json`. Web forms still get redirects. A suspended account gets a JSON 401.
Files: `api/src/authRoutes.js`, `api/app.js`.

**Token sign-in.** A JSON sign-in returns `token`. The app sends it as `Authorization: Bearer <token>`. It is the session id, so it
stays valid for 90 days after the last request, and sign-out or deleting the account cancels it. Files: `api/app.js`, `api/src/authRoutes.js`.

**Delete my account.** `DELETE /api/account` for customers and vendors, as Apple and Google require. It uses the same rules as
the staff delete: refused while orders or refunds are open, and it removes personal details but keeps order records. It now also signs the
account out on every device, for the staff delete too. Files: `api/src/accounts.js`, `api/src/generalRoutes.js`, `api/src/adminRoutes.js`.

**Stripe return to the app.** `POST /api/order/confirm` with `returnTo: 'app'` sends the customer back through
`/checkout/return?app=1`, which opens `APP_RETURN_URL?checkout=<id>`. The phone's browser does not need to be signed in.
The app then reads `GET /api/checkouts/:id`. The reply now includes `paid`. Files: `api/src/payments.js`, `api/src/orders.js`, `api/src/customerRoutes.js`.

**Smaller app fixes.** `/send-verification` accepts `referralCode` in the body (the web still uses the `/r/` link).
Avatar uploads answer `{ success, url }` in JSON. Photo addresses are relative (`/uploads/...`), so the app adds the site's address in front.

### Not done (follow-up issues)

- Push notifications: device tokens and sending from `notify()`.
- A minimum app version check, so old installs can be asked to update.

## December 30, 2026 (branch `claude/happy-goldberg-8hbmm5`): restaurants and grocery stores

Built on `main` at `b87e185`.

### Check before merging or deploying

- **Existing stores stay as they are.** Every store made before this was saved as a restaurant. A real grocery store has to be
  switched by an admin in the back office (Contacts, the store, Business type). Until then it can't list new groceries.
- **Listings of the wrong kind are left alone.** A restaurant's old grocery items, or a grocery store's old meals or mystery boxes,
  stay on sale and can still be edited. Only new listings and category changes are checked.
- **The database updates itself** when the API starts: `vendors.business_type` can now be empty and has no default. Saved values stay.

### Added

**Choose restaurant or grocery store at sign-up.** The vendor form asks first, with nothing picked, and won't send without an
answer. The API refuses a vendor sign-up without one. Files: `web/public/register.html`, `api/src/authRoutes.js`.

**Grocery dashboard** at the same address, `/vendor/dashboard`, for grocery stores: add a grocery item, run an offer, and a
**Shelf check** of items hidden for being too close to their date or within 5 days of it. No mystery boxes or dine-in.
Files: `web/public/vendor-grocery-dashboard.html`, `web/server.js`.

### Changed

**Each store lists only its own kind.**

| | Restaurant | Grocery store |
|---|---|---|
| Categories | Premium Dine-in, Everyday deals | Grocery |
| Dine-in | Yes | No |
| Mystery boxes | Yes | No (`/vendor/mystery-boxes/new` goes to the dashboard) |

The add and edit product forms show only the store's categories. Files: `api/src/vendorRoutes.js`, `web/public/product-form.js`.

**Only admins change the store type.** The store's account page shows it, and hides the dine-in refund for grocery stores.
`PUT /vendor/account` ignores `business_type`. Files: `web/public/vendor-account.html`.

`GET /api/session` now also gives `businessType` for a signed-in store.

### Tests

84 tests in `api/test` pass. New ones cover the sign-up choice, the listing rules for each type, and each type's pages.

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
