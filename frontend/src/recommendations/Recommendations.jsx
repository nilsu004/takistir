import { useEffect, useRef } from 'react';
import { Button, ProductArt } from '../components.jsx';
import { useStore } from '../Store.jsx';
import { money } from '../data.js';
import './recommendations.css';

export function Recommendations({ product, products, onClose }) {
  const dialog = useRef(null);
  const { cart, cartBusy, addToCart, toast } = useStore();
  useEffect(() => {
    const node = dialog.current;
    node.showModal();
    return () => node.close();
  }, []);
  return (
    <dialog
      className="look-popup"
      ref={dialog}
      aria-labelledby="look-heading"
      onCancel={onClose}
    >
      <button
        type="button"
        className="icon-button look-close"
        aria-label="Close recommendations"
        onClick={onClose}
      >
        ×
      </button>
      <p className="eyebrow">✓ {product.name} added to cart</p>
      <h2 id="look-heading">Complete the Look</h2>
      <div className="look-suggestions">
        {products.map((item) => {
          const added = cart.some((row) => row.id === item.id);
          return (
            <article key={item.id}>
              <a href={'#/product/' + item.id}>
                <ProductArt product={item} />
                <h3>{item.name}</h3>
              </a>
              <p>{money(item.price)}</p>
              <Button
                secondary
                disabled={added || cartBusy}
                aria-label={(added ? 'In cart: ' : 'Add to cart: ') + item.name}
                onClick={() => addToCart(item.id)}
              >
                {added ? '✓ In cart' : '+ Add to cart'}
              </Button>
            </article>
          );
        })}
      </div>
      <div className="look-popup-actions">
        {toast && toast !== 'Product added to your cart.' && (
          <p role="status">{toast}</p>
        )}
        <button className="text-button" onClick={onClose}>
          Continue shopping
        </button>
        <a className="button" href="#/cart">
          View cart
        </a>
      </div>
    </dialog>
  );
}
