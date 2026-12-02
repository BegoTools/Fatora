# POS payment boundary

`SaleInvoice` currently has one `paymentMethod` and one aggregate `paid` field.
The cashier may therefore record one collected account (cash, card, or wallet)
and leave the remainder as customer credit. The POS deliberately refuses a
cash-plus-card/wallet collection: persisting it as one method would create an
incorrect treasury record.

To persist a real multi-account split, add a durable `SalePayment` entity (sale
id, treasury account id, method, amount, reference, lifecycle status) and make
the reducer post one auditable treasury transaction per payment. Do not encode
such a split in `notes`, duplicate `SaleInvoice`s, or synthetic transactions.

Suspended sales are browser-local convenience sessions only. They do not create
an invoice, adjust stock, or create a treasury transaction, and are not a
replacement for a durable order-draft entity.
