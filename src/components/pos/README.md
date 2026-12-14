# POS sales and payment workflow

The checkout form validates split tenders in `posSession.ts`. A posted invoice can contain multiple tender allocations. Each collected allocation refers to a treasury account. The reducer records the net amount after cash change and writes the corresponding treasury movements. Credit is the unpaid portion. A walk-in sale cannot carry an outstanding balance.

New POS invoices use `checkout` in AppContext. It evaluates `stageCheckout` once, then saves the accepted snapshot and dirty flag together in a dedicated IndexedDB transaction. The invoice ID identifies the operation through retries. A failed write keeps the snapshot in memory and blocks further commands. Only a successful local confirmation publishes the state and permits a receipt. The cloud result can arrive later. A known newer version that cannot be loaded blocks the sale. When the server is unreachable without evidence of newer stock, checkout can continue locally. A confirmed conflict requires review.

After a completed sale the next cart starts with a walk-in customer and cash. Suspended carts and pre-update drafts retain the manual payment flag, split amounts, fees, branch, existing main warehouse, unit and date. Resuming requires fresh approval for discounts above the cashier limit.

Run `npm run test:e2e:checkout` for the isolated failure and concurrency suite.

Suspended sales are browser-local carts scoped by company and operator. They have no effect on stock, customer balances or treasury accounts. Pre-team v1 carts remain in local storage and are not automatically claimed by a signed-in company. Posted invoices and saved document drafts are separate from suspended carts.

Run `npm run test:e2e:ui` for an isolated checkout, and `npm run test:e2e:recovery` for the reload and backup round trip.
