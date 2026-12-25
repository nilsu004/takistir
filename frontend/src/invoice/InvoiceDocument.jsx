import { EmptyState, Notice } from '../components.jsx';
import { displayDate, money } from '../data.js';

export function InvoiceDocument({ id, user, data: invoice, loading, error }) {
  if (loading)
    return (
      <main className="container page">
        <Notice>Loading invoice…</Notice>
      </main>
    );
  if (error?.status === 404)
    return (
      <main className="container page">
        <EmptyState
          title="Invoice not found"
          href="#/orders"
          action="View orders"
        />
      </main>
    );
  if (error)
    return (
      <main className="container page">
        <Notice error>{error.message}</Notice>
      </main>
    );
  if (!invoice) return null;
  return (
    <main className="container page invoice-page">
      <div className="button-row no-print">
        <a
          className="text-button"
          href={
            user.role === 'sales-manager'
              ? '#/sales-manager'
              : `#/orders/${encodeURIComponent(id)}`
          }
        >
          ← {user.role === 'sales-manager' ? 'Sales panel' : 'Order details'}
        </a>
        <a
          className="button"
          href={`/api/orders/${encodeURIComponent(id)}/invoice.pdf`}
          download
        >
          Download PDF
        </a>
        <button
          className="button button-secondary"
          onClick={() => window.print()}
        >
          Print
        </button>
      </div>
      <article className="panel invoice">
        <div className="invoice-heading">
          <span className="brand">Takıştır</span>
          <div>
            <h1>Invoice</h1>
            <p>{invoice.invoiceNumber}</p>
          </div>
        </div>
        <p>
          {displayDate(invoice.date)} · {invoice.status}
        </p>
        <h2>Bill to</h2>
        <p>
          {invoice.customerName}
          <br />
          {invoice.customerEmail}
          <br />
          {invoice.address}
        </p>
        {invoice.taxId && <p>Tax ID: {invoice.taxId}</p>}
        {invoice.cardLast4 && <p>Paid with card **** {invoice.cardLast4}</p>}
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Product</th>
                <th>Quantity</th>
                <th>Unit price</th>
                <th>Total</th>
              </tr>
            </thead>
            <tbody>
              {invoice.items.map((item) => (
                <tr key={item.id}>
                  <td>{item.name}</td>
                  <td>{item.qty}</td>
                  <td>{money(item.price)}</td>
                  <td>{money(item.price * item.qty)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="summary-line summary-total">
          <strong>Total ({invoice.currency})</strong>
          <strong>{money(invoice.total)}</strong>
        </div>
        <Notice>
          This invoice was also emailed to {invoice.customerEmail} as a PDF.
        </Notice>
      </article>
    </main>
  );
}
