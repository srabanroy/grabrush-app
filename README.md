# Grabrush - Food Discovery & Vendor Mystery Box App

Grabrush now supports both customer food discovery and vendor management of products and mystery boxes. Includes secure authentication, email verification, vendor dashboards, order status workflow, and dynamic inventory features.

> Recent update: The codebase was modularized. Monolithic route logic in `app.js` has been split into focused modules under `src/` (auth, vendor, general pages, email helpers, database bootstrap, and a route aggregator). This makes onboarding and extension much simpler.

What changed in each update is in the [changelog](CHANGELOG.md).

## Features

### Core (Customers)
- Email verification registration flow
- Secure login (bcrypt hashed passwords)
- Session-based auth
- Food / restaurant photo gallery
- Responsive design

### Vendor Capabilities
- Vendor registration & login
- Vendor dashboard with real-time metrics:
  - Today's orders
  - Ready for pickup orders
  - Completed orders
- Create and manage products (image, category, quantity, price, discount, premium flag, pickup window, enable today)
- Create mystery boxes composed of selected products with quantities (transaction + batch insert)
- View recent orders with inline status updates (in_progress → ready → completed)
- View product and mystery box listings
 - Edit & delete existing products (inline updates)
 - Unified catalog endpoint with filter modes (all, premium, discounted, mystery)
 - Schedule time‑bound product discount offers (fixed price or percentage)
 - Offers published now or at midnight on a later date, with repeats, random discounts, editing and history
 - Account summary dashboard (aggregate stats: total orders, monthly earnings, pending orders)

### Technical / Platform
- MySQL relational schema with tables: users, vendors, products, mystery_boxes, mystery_box_items, orders
- Input validation using `express-validator`
- Rate limiting (`express-rate-limit`) for login and vendor APIs
- Winston structured logging (JSON output, colorized console)
- Graceful shutdown handling
- Parameterized queries (mysql2) protecting against SQL injection
- Modular architecture (separate routers & bootstrap initializer)

## Project Structure

Two apps in one repository (npm workspaces), deployed as two services.

```
api/                       # The API: everything a web or mobile client calls
  app.js                   # Server bootstrap: middleware, rate limiters, routers
  database.js              # MySQL pool & helpers
  src/                     # Routes (*Routes.js) and business logic
  uploads/                 # Uploaded photos, served at /uploads/... (not in git)
  scripts/                 # create-admin, demo
  test/                    # End-to-end tests, run through the web app
web/                       # The web app: customer, vendor and back office
  server.js                # Serves pages, forwards every other request to the API
  pages.js                 # The two pages rendered with the visitor's name
  public/                  # Static pages, scripts, styles, fonts
```

The browser only talks to the web app, so cookies, form posts and redirects stay on one site.
A mobile app talks to the API directly. `GET /api/session` says who is signed in.

## Architecture Overview

1. A browser request enters the web app (`web/server.js`), which serves static files and pages and forwards the rest to the API.
2. API middleware (`api/app.js`): JSON/urlencoded parsing, uploads, session, rate limiting.
3. Aggregated router (`buildRouter()`) delegates to:
   - `authRoutes` for authentication & verification
   - `generalRoutes` for profile, favorites and session data
   - `vendorRoutes` for vendor dashboard, products, mystery boxes, orders
4. Vendor-specific endpoints enforce session + userType check in `vendorRoutes` middleware.
5. Data access uses `executeQuery` with parameterized SQL.
6. On server start: DB connection tested, `initDatabase()` runs idempotent DDL ensuring tables and columns.
7. Logging centralized via `logger.js` (replace ad-hoc `console.log`).

## Database Initialization Flow
`initDatabase()` (in `src/bootstrap.js`) executes CREATE TABLE IF NOT EXISTS for base tables, then uses INFORMATION_SCHEMA introspection to add missing columns or relax NOT NULL constraints safely:

1. Helper functions `columnExists()` and `ensureColumn()` guard each ALTER so duplicate column errors are eliminated.
2. `ensureModifyNullable()` adjusts existing columns to allow NULL when needed without throwing on repeated runs.
3. This approach avoids noisy duplicate column errors and prepared statement issues that arose with earlier SHOW COLUMNS patterns.
4. Add new schema changes by appending CREATE / ALTER guarded by these helpers; restart to apply.

Result: Launches are idempotent, producing clean logs even after multiple restarts.

## Adding a New Route / Feature

1. Create a new router file under `src/` (e.g. `orderHistoryRoutes.js`).
2. Export an Express Router instance.
3. Import and mount it inside `src/routes/index.js` (decide a path prefix, e.g. `/orders`).
4. If it needs DB, import `{ executeQuery }` from `database.js`.
5. If it needs logging, import `logger` from `src/logger.js`.
6. Add input validation with `express-validator` where appropriate.

Example skeleton:
```js
// src/orderHistoryRoutes.js
const express = require('express');
const { executeQuery } = require('../database');
const router = express.Router();
router.get('/orders/history', async (req, res) => {
  if (!req.session.userId) return res.status(401).json({ success:false, error:'Auth required'});
  const result = await executeQuery('SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC', [req.session.userId]);
  if (!result.success) return res.status(500).json({ success:false, error: result.error });
  res.json({ success:true, data: result.data });
});
module.exports = router;
```
Then in `src/routes/index.js`:
```js
const orderHistoryRoutes = require('../orderHistoryRoutes');
router.use('/', orderHistoryRoutes);
```

## Environment Variables

| Variable | Purpose | Default |
|----------|---------|---------|
| PORT | Port of the app being started | web 9000, API 9001 |
| API_URL | Web app only: where the API is | http://127.0.0.1:9001 |
| NODE_ENV | Environment mode | development |
| LOG_LEVEL | Winston log level | info |
| DB_HOST | MySQL host | localhost |
| DB_PORT | MySQL port | 3306/your docker mapping |
| DB_USER | MySQL user | root (not recommended) |
| DB_PASSWORD | MySQL password | (none) |
| DB_NAME | Database name | Practice (example) |
| EMAIL_USER | SMTP user (Gmail) | — |
| EMAIL_PASS | SMTP app password | — |

## Troubleshooting

| Symptom | Likely Cause | Fix |
|---------|--------------|-----|
| Server starts but tables missing | `initDatabase()` not executed | Ensure import & call remain in `app.js` after `testConnection()` |
| Login always redirects to `/` | Session not persisting | Check cookie settings (secure flag in non-HTTPS) & ensure `express-session` secret stable |
| Verification email not sent | Bad Gmail App Password or less secure settings | Regenerate App Password, verify `EMAIL_USER/PASS` |
| 403 on vendor endpoints | Logged in as customer | Login with vendor account or ensure registration set `userType=vendor` |
| Rate limit errors | Too many rapid requests | Adjust limits in `app.js` (loginLimiter / vendorApiLimiter) |
| CORS issues (future APIs) | Access from different origin | Add and configure `cors` middleware |
| Prepared statement error with `LIMIT ?` | MySQL version / driver quirk | Inline validated numeric LIMIT (e.g. clamp and string interpolate) instead of placeholder |
| Scheduled offer insert fails (undefined new_price) | Missing normalization of discount fields | Ensure `discount_type` + numeric field provided; empty strings → null; supply required new_price or discount_percentage based on type |

## Logging
Use `logger.info('message')`, `logger.error(err)` instead of `console.log`. Output is timestamped & colorized for dev; JSON structure supports future log aggregation.

## Security Hardening Ideas (Not Yet Implemented)
Add `helmet`, CSRF protection for form posts, password reset flow, structured authorization roles beyond simple vendor/customer flag.

## Testing (Suggested Setup)
Install dev dependencies:
```bash
npm install --save-dev jest supertest
```
Add a basic test file in `tests/` and a script in `package.json`:
```json
"scripts": { "test": "jest" }
```

## Deployment Notes
- Ensure `NODE_ENV=production` so cookies are secure and logs are appropriately leveled.
- Provide real SMTP credentials.
- Run behind a reverse proxy (NGINX) handling TLS; set `trust proxy` in Express if using secure cookies over proxy.

## Contributing Guidelines (Internal)
1. Keep route handlers thin; push complex logic into helper modules.
2. Validate all external input.
3. Prefer parameterized queries only (never string concat for SQL).
4. Update this README when adding new top-level routes or environment variables.
5. Run a quick manual test (login, product create, mystery box create) before pushing.

---
Below are the original instructions & reference details (unchanged) for quick access.

## Setup Instructions

### 1. Install Dependencies
```bash
npm install
```

### 2. Database Setup
Create a MySQL database and update the connection settings in `database.js` or set environment variables:
Install docker.
Then run:
```
docker run -d --name mysql-dev \
  -e MYSQL_ROOT_PASSWORD='M@nchester1995' \
  -e MYSQL_DATABASE='Practice' \
  -e MYSQL_USER='myapp_user' \
  -e MYSQL_PASSWORD='myapp_pass' \
  -p 3307:3306 \
  -v mysql-data:/var/lib/mysql \
  mysql:8.0
```
Your MySQL server is now running at localhost:3307, and you have a database ready with the name "Practice"

Now, if you use this environment variables:
```env
DB_HOST=localhost
DB_PORT=3307
DB_USER=myapp_user
DB_PASSWORD=myapp_pass
DB_NAME=Practice
```
You are now ready to run the application.

### 3. Email Configuration
For email verification to work, you need to configure email settings. In `api/.env`:

```env
EMAIL_USER=your-email@gmail.com
EMAIL_PASS=your-app-password
```

**For Gmail:**
1. Enable 2-factor authentication
2. Generate an App Password
3. Use the App Password as EMAIL_PASS

### 4. Additional Environment Options

Each app reads the `.env` file in its own folder. Put the database, email and payment settings in `api/.env`:
```env
NODE_ENV=development
LOG_LEVEL=info
TRUST_PROXY=1
```
`TRUST_PROXY=1` tells the API that the web app is in front of it. Don't set `PORT` to the same value in both.

### 5. Run the Application
In two terminals:
```bash
npm run start:api
```
```bash
npm run start:web
```

Open `http://localhost:9000`. (`dev:api` and `dev:web` restart on changes.)

## User & Vendor Flow

1. **Home** (`/`), **Sign in** (`/login`) and **For restaurants** (`/for-restaurants`) - Public pages
2. **Email Verification** (`/verify-email`) - New users enter email to receive verification link
3. **Registration** (`/register?token=...`) - Complete registration after email verification
4. **Food Photos** (`/food-photos`) - Authenticated customers see random food photos
5. **Vendor Dashboard** (`/vendor/dashboard`) - Vendor overview, metrics, products, boxes, orders
6. **Add Product** (`/vendor/products/new`) - Form to create product
   - **Upload a spreadsheet** (`/vendor/products/upload`) - Add or update up to 500 products from an Excel or CSV file, and match many photos to them by file name
   - **Product photos** (`/vendor/product-photos`) - Add, remove and reorder every product's photos
7. **Create Mystery Box** (`/vendor/mystery-boxes/new`) - Compose product bundle

## Pages

- **Login**: Email and password fields with "Not a member yet?" link
- **Verify Email**: Email input to send verification link
- **Register**: Complete registration form with all user details
- **Food Photos**: Gallery of random food images for logged-in users
- **Vendor Dashboard**: Metrics, product & mystery box listing, recent orders, status actions
- **Add Product**: Product creation form
- **Create Mystery Box**: Product selection & batch creation form

All pages have "Grabush" as the centered title.

## Security Features

- Password hashing with bcrypt
- Email verification before registration
- Session-based authentication
- SQL injection protection with parameterized queries
- Rate limiting for brute-force mitigation
- Secure cookie (secure + httpOnly + sameSite) in production
- Input validation with `express-validator`

## API Endpoints (Vendor)

Base: `http://localhost:9000`

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | /vendor/products | Create product |
| POST | /vendor/photos | Upload one photo (`image_file`, 15 MB at most). Answers with its `url`, to send in a product's `photos` |
| GET  | /vendor/products/import/template | CSV template for many products. `?products=1` fills it with the store's products |
| GET  | /vendor/products/import/columns | The columns a store can use, with hints and choices |
| POST | /vendor/products/import/check | Check an Excel (.xlsx) or CSV file (`file`) or edited rows (`rows`, JSON). Saves nothing |
| POST | /vendor/products/import/publish | Save checked rows: all of them, or none if one has a mistake |
| GET  | /vendor/products | List vendor products |
| PUT  | /vendor/products/:id | Update product fields |
| DELETE | /vendor/products/:id | Delete a product |
| GET  | /vendor/catalog?filter=premium | Unified catalog (products + mystery boxes) with optional filter (all|premium|discounted|mystery) |
| POST | /vendor/mystery-boxes | Create mystery box (transaction + batch insert) |
| GET  | /vendor/mystery-boxes | List vendor mystery boxes |
| GET  | /vendor/dashboard/metrics | Dashboard metrics (today, ready, completed) |
| GET  | /vendor/orders?limit=20 | Recent orders (LIMIT inlined & validated) |
| PUT  | /vendor/orders/:id/status | Update order status (in_progress, ready, completed) |
| GET, POST | /vendor/offers | List offers, or create them now or for a later date |
| PUT, DELETE | /vendor/offers/:id | Edit an unsold offer, or unpublish it |
| GET  | /vendor/account/summary | Vendor profile + aggregate stats |

### Product Create Request Body
```json
{
  "image_url": "https://example.com/a.jpg",
  "name": "Salad Bowl",
  "description": "Fresh mixed greens",
  "category": "Salads",
  "quantity": 50,
  "price": 8.99,
  "discount": 1.00,
  "is_premium": true,
  "pickup_start_time": "2025-11-02T15:00:00",
  "pickup_end_time": "2025-11-02T18:00:00",
  "enable_today": true
}
```

### Mystery Box Create Request Body
```json
{
  "title": "Evening Combo",
  "product_ids": [ { "id": 3, "quantity": 2 }, { "id": 7, "quantity": 1 } ],
  "price": 24.50,
  "quantity": 10,
  "pickup_start_time": "2025-11-02T19:00:00",
  "pickup_end_time": "2025-11-02T21:00:00"
}
```

### Order Status Update
```json
{ "status": "ready" }
```

### Example Metrics Response
### Account Summary Response (Example)
```json
{
  "success": true,
  "data": {
    "vendor": {
      "id": 3,
      "business_name": "Tasty Bites",
      "email": "vendor@example.com",
      "location": "Downtown",
      "business_contact": "555-1234"
    },
    "stats": {
      "totalOrders": 120,
      "monthlyEarnings": 1540.25,
      "pendingOrders": 6
    }
  }
}
```

### Unified Catalog Filtering
`GET /vendor/catalog?filter=discounted`
Filters:
* `all` (default) – every product & mystery box.
* `premium` – products with `is_premium = true`.
* `discounted` – products where `discount > 0`.
* `mystery` – only mystery boxes.

```json
{
  "success": true,
  "data": {
    "todaysOrders": 5,
    "readyOrders": 2,
    "completedOrders": 11
  }
}
```

## Database Schema Overview

```
users(id, name, email UNIQUE, password, street, city, zip, phone, is_verified, verification_token, created_at)
vendors(id, business_name, email UNIQUE, password, location, business_contact, is_verified, verification_token, created_at)
products(id, vendor_id FK, image_url, name, description, category, quantity, price, discount, is_premium, pickup_start_time, pickup_end_time, enable_today, created_at, updated_at)
mystery_boxes(id, vendor_id FK, title, price, quantity, pickup_start_time, pickup_end_time, created_at, updated_at)
mystery_box_items(id, mystery_box_id FK, product_id FK, quantity, created_at)
orders(id, vendor_id FK, user_id FK, mystery_box_id FK NULL, product_id FK NULL, order_type ENUM('product','mystery_box'), price, description, pickup_start_time, pickup_end_time, status ENUM('in_progress','ready','completed'), created_at, updated_at)
offers(id, vendor_id FK, product_id FK, discount_percent, random_min/max, offer_date, slot_start, slot_end, publish_at, starts_at, ends_at, repeats, series_id, announced_at, cancelled_at)
scheduled_offers: no longer used. Kept so old rows aren't lost.
```

## Development Tips
- Run `npm install express-validator express-rate-limit winston` if not already installed.
- Check logs: Winston prints structured logs to console.
- Adjust rate limits in `app.js` for different environments.
- Consider adding `helmet` for further HTTP header hardening.
 - Use `src/bootstrap.js` for schema evolution (idempotent ALTERs only).
 - New routers should be registered in `src/routes/index.js`.

## Future Improvements
- Edit/Delete for products and mystery boxes
- Paginated & filterable orders
- Customer ordering & payment integration
- Real-time updates (WebSockets) for order status changes
- OpenAPI / Swagger spec generation
- Unit & integration tests (Jest / Supertest)

## License
Proprietary - All rights reserved (adapt as needed).

## Orders and payments

Customers buy vendors' real mystery boxes and products. Prices and stock always come from the database.

| Setting | What it does |
| --- | --- |
| `STRIPE_SECRET_KEY` | Turns on Stripe Checkout. Use a `sk_test_...` key locally; live keys are refused unless `NODE_ENV=production`. Without a key, orders are marked paid by a built-in test provider and no money moves. Production will not take orders without a key. |
| `STRIPE_WEBHOOK_SECRET` | Lets Stripe confirm payments at `/stripe/webhook`. Optional: the app also checks with Stripe when the customer returns and once a minute after a payment expires. |
| `PLATFORM_FEE`, `DELIVERY_FEE` | Fees in dollars. Default `1` and `0`, because orders are pickup only. |
| `PUBLIC_URL` | The web app's address, used in emails and payment links. |
| `SESSION_SECRET` | Signs the sign-in cookie. Required in production, at least 32 characters: `openssl rand -hex 32`. Without it, a local restart signs everyone out. |
| `TRUST_PROXY` | How many proxies are in front of each app. For the API, the web app counts as one. Default `1` in production and `0` elsewhere. Use `0` only if visitors reach the app directly. |
| `EMAIL_TRANSPORT=log` | Writes emails to the log and sends nothing. Use it for local work. |

A product's discount is a percentage off its price. Dates are stored in UTC.

## Offers and dine-in

- An offer is on sale from `publish_at` until `ends_at`. That is worked out from the time on every request, so nothing has to
  run at midnight. The once-a-minute upkeep only plans the next repeat and sends deal alerts. Slots use the store's time zone.
- Dine-in items are sold for today's dine-in hours only, and the price includes the service
  charge: at least 10% of the discounted price and at most 50%. Admins change both.
- A dine-in order not marked as served 30 minutes after its slot becomes `unfulfilled` and is partly refunded, at the vendor's
  rate (10% or more, `vendors.dine_in_refund_percent`).

## Pickup PIN

Every pickup order has a 4-digit PIN (`orders.pickup_pin`), shown to the customer on My orders and the order page and in the
confirmation email. Orders from one store in one checkout share it. At the counter the customer says it and the staff type it on the
Orders page (`POST /vendor/orders/:id/pickup`), which completes the order and saves the time in `orders.picked_up_at`. The store's API
never returns the PIN. It works during the pickup window only, and five wrong tries pause the order for 15 minutes.

- **No PIN by the end of the window:** the order counts as not collected. There is no refund and the store is still paid. Its status
  stays `in_progress` or `ready`, and both sides are told once.
- **Report a problem:** from the start of the window until 24 hours after pickup (or after a missed window), the customer can report one
  problem per order. It opens a conversation in the back office inbox, where the team can refund 1 to 100% of the price, once. The refund
  comes off the store's payout. Admins can change the 24 hours.
- **Dine-in** has no PIN. The store marks it as served.

## Ratings

After pickup the customer can give 1 to 5 stars for pickup, quality and quantity, each on its own, or skip. A skipped order can
still be rated from My orders. Dine-in orders are rated on service instead of pickup, once the store marks them as served. Each
order is rated once (`ratings` table), and the store sees it on the Orders page. Customers see a store's average once 5 orders are
rated (admins can change that number).

## Dashboards

Customers get theirs at the top of `/account`: money saved, next pickup, credit, invite link and recent orders. Savings come from
`orders.original_price`, saved at purchase, so orders from before that column don't count. Vendors get `/vendor/insights`: sales by
day, best sellers, busiest hours, rating, and earnings after commission. The back office opens on its own dashboard: sales, income,
orders, customers, top stores and what needs attention, for today, 7 or 30 days. Support staff see it without the money. All three are
worked out in `src/insights.js`.

## Groceries

A product in the `grocery` category needs a brand and an `expiry_date`. It is good until the end of that day in the store's own
time zone, and is hidden and can't be bought once fewer than 36 hours are left (admins can change that).
Customers see a red "Close to expiry" sticker in its last 7 days. An optional `product_type` ("Whole milk") groups the same
item across brands: an offer can discount one brand (its expiry date has to be confirmed in the offer form) or every item of a
type (`product_type` and `discount_percent` in place of `items`), which makes one offer per matching item that isn't too close
to expiry.
Groceries are picked up within 24 hours of ordering. Pickup reminders go out in the app and by email 3 hours and 1 hour
before the deadline. `DEFAULT_TIME_ZONE` (default `America/New_York`) applies to stores that haven't sent theirs yet.

## Back office

`/admin` is for the team only, with its own accounts. Create the first one with
`ADMIN_PASSWORD='...' npm run create-admin -- you@example.com "Your Name"`, then invite the rest from the Team page.

- Roles are in `src/staff.js`. Admins can do everything. Support sees the inbox and customer records. Every endpoint checks the
  role, and every change goes to the activity log.
- The `transactions` and `audit_log` tables refuse updates and deletes through database triggers. If the database user may not
  create triggers, the app logs a warning when it starts.
- Payouts: from 2 AM (`DEFAULT_TIME_ZONE`) each vendor's finished orders become one invoice and one Stripe transfer. A failed
  transfer is tried 5 times, then waits for an admin. A vendor needs a Stripe account ID (`acct_...`) on their record.
- A store that signs up itself stays hidden, and isn't paid, until an admin presses Approve store on its record. Stores an admin adds are approved already.
- Deleting an account erases the person's details and keeps the orders and payments.
- Referrals start on. When a friend someone invited picks up their first order, the inviter gets 10% off their next 3 orders, for up to 10 friends. The friend gets nothing. The discount applies at checkout by itself; the customer can remove it for one order. Admins change the percent, the number of orders and the cap, or turn referrals off, under Business rules. Discounts and credit lower what the customer pays, never what the vendor earns.
- Business rules: admins change the commission, platform fee, referral reward, cancellation limit, pickup and expiry times, dine-in charges and refunds, highest discount, rating and stock limits and the donation share on one page, without a release. The numbers in this README are where they start. To add a rule, put its starting value in `api/src/config.js` and describe it in `GROUPS` in `api/src/settings.js`. Read it as `config.name` when it is needed; never copy it when the API starts.
- Hunger donations: GrabRush gives 1% of its profit to fight hunger. Each customer chooses animal hunger, human hunger or both when they sign up, and can change it on `/account`. The admin dashboard shows 1% of the commission from each cause's customers for the chosen period; "both" is split in half.

| Setting | What it does |
| --- | --- |
| `COMMISSION_PERCENT`, `COMMISSION_MINIMUM` | GrabRush's share of each order (all that a customer buys from one store in one checkout): the percentage, or the minimum in dollars if that is more. Default `5` and `1`. Never more than the order itself. Only starting values: once an admin changes the commission under Business rules, that wins. Admins can also set a rate per vendor; `0` means no commission. |
| `INBOUND_EMAIL_SECRET` | Turns on `POST /inbound/email`, for a mail service to deliver support email as JSON (`from`, `subject`, `text`, `messageId`) with the secret in `X-Inbound-Secret`. |

## Try it on your computer

`npm run demo` starts the app at http://localhost:9000 with sample stores. Payments and email are faked,
so nothing is charged or sent. It needs a local MySQL and only uses a database named `grabrush_demo`.

- Set `DEMO_DB_PORT`, `DEMO_DB_USER` and `DEMO_DB_PASSWORD` if yours is not root with no password on 3306.
- `npm run demo -- --reset` starts again with fresh sample data. Pickup times are set when the data is added.
- Customer `cust@test.local`, vendor `vend@test.local`, back office `admin@test.local` and `support@test.local`, all with password `Pass1234`. These exist only in the demo.
- `render.yaml` hosts the same demo on Render's free plan (`demo/Dockerfile`, app and database in one container). Render asks for `DEMO_CUSTOMER_PASSWORD` and `DEMO_STAFF_PASSWORD`, which replace `Pass1234` there. The free plan sleeps after 15 quiet minutes, and each start resets the sample data.

## Tests

The tests use a throwaway MySQL or MariaDB database whose name must end in `_test`. They delete its data. They never contact Stripe, Gmail or a map service.

```
TEST_DB_USER=root TEST_DB_PASSWORD=... TEST_DB_NAME=grabrush_test npm test
```
