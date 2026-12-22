import { useEffect, useRef, useState } from 'react';
import { Button, Field } from '../components.jsx';
import { readLooks, saveLooks } from '../recommendations/select.js';
import './look.css';

export function LookCollections({ products }) {
  const [looks, setLooks] = useState(readLooks);
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [error, setError] = useState('');
  function persist(next) {
    try {
      saveLooks(next);
      setLooks(next);
      setEditing(null);
      setDeleting(null);
      setError('');
    } catch {
      setError('Unable to save. Allow browser storage and try again.');
    }
  }
  function open(look) {
    setError('');
    setDeleting(null);
    setEditing(look);
  }
  return (
    <>
      <div className="manager-heading">
        <div>
          <h2>Look Collections</h2>
          <p className="muted">
            Group 2–5 pieces to show them together under Complete the Look.
            Saved in this browser only.
          </p>
        </div>
        <Button onClick={() => open({ name: '', ids: [] })}>
          + Create Look
        </Button>
      </div>
      {error && !editing && <p role="alert">{error}</p>}
      {!looks.length && (
        <div className="look-empty">
          <div>
            {products.slice(0, 3).map((p) => (
              <img key={p.id} src={'/assets/' + p.image} alt="" />
            ))}
          </div>
          <h3>Create your first look</h3>
          <p>
            Choose pieces that work together. Each piece will recommend the
            others.
          </p>
        </div>
      )}
      <div className="look-cards">
        {looks.map((look) => {
          const members = look.ids
            .map((id) => products.find((p) => p.id === id))
            .filter(Boolean);
          return (
            <article key={look.id}>
              <div className="look-strip">
                {members.map((p) => (
                  <a key={p.id} href={'#/product/' + p.id} title={p.name}>
                    <img src={'/assets/' + p.image} alt={p.name} />
                  </a>
                ))}
              </div>
              <h3>{look.name}</h3>
              <p className="muted">
                {members.length} pieces ·{' '}
                {members.map((p) => p.name).join(' · ')}
              </p>
              {members.length < look.ids.length && (
                <small>
                  Some products were removed. Edit this look to replace them.
                </small>
              )}
              <div className="manager-actions">
                {deleting === look.id ? (
                  <>
                    <strong>Delete this look?</strong>
                    <Button
                      onClick={() =>
                        persist(looks.filter((item) => item.id !== look.id))
                      }
                    >
                      Confirm delete
                    </Button>
                    <button
                      className="text-button"
                      onClick={() => setDeleting(null)}
                    >
                      Cancel
                    </button>
                  </>
                ) : (
                  <>
                    <Button secondary onClick={() => open(look)}>
                      Edit look
                    </Button>
                    <button
                      className="text-button"
                      onClick={() => setDeleting(look.id)}
                    >
                      Delete
                    </button>
                  </>
                )}
              </div>
            </article>
          );
        })}
      </div>
      {editing && (
        <LookEditor
          look={editing}
          products={products}
          error={error}
          onClose={() => {
            setEditing(null);
            setError('');
          }}
          onSave={(item) =>
            persist(
              editing.id
                ? looks.map((row) => (row.id === editing.id ? item : row))
                : [...looks, item],
            )
          }
        />
      )}
    </>
  );
}

function LookEditor({ products, look, error, onClose, onSave }) {
  const dialog = useRef(null);
  const [name, setName] = useState(look.name);
  const [query, setQuery] = useState('');
  const [ids, setIds] = useState(() =>
    look.ids.filter((id) => products.some((p) => p.id === id)),
  );
  const picks = ids
    .map((id) => products.find((p) => p.id === id))
    .filter(Boolean);
  const available = products.filter(
    (p) =>
      !ids.includes(p.id) &&
      [p.name, p.category, p.id, p.material]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  useEffect(() => {
    const node = dialog.current;
    node.showModal();
    return () => node.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="look-editor"
      aria-labelledby="look-title"
      onCancel={onClose}
    >
      <header>
        <h2 id="look-title">{look.id ? 'Edit look' : 'Create look'}</h2>
        <button
          type="button"
          aria-label="Close"
          className="icon-button"
          onClick={onClose}
        >
          ×
        </button>
      </header>
      <div className="look-body">
        <Field
          label="Look name"
          value={name}
          maxLength={60}
          placeholder="Golden Elegance"
          onChange={(e) => setName(e.target.value)}
        />
        <div className="look-tools">
          <strong aria-live="polite">{ids.length} / 5 selected</strong>
          <small>
            Only in-stock pieces with a price appear as recommendations.
          </small>
        </div>
        <div className="look-grid">
          {picks.map((p) => (
            <div className="look-piece" key={p.id}>
              <img src={'/assets/' + p.image} alt="" />
              <strong>{p.name}</strong>
              <button
                className="look-remove"
                aria-label={'Remove ' + p.name}
                onClick={() => setIds(ids.filter((id) => id !== p.id))}
              >
                ×
              </button>
            </div>
          ))}
        </div>
        {ids.length < 5 ? (
          <>
            <Field
              type="search"
              label="Choose pieces"
              placeholder="Search by name, category, material or ID"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <div className="look-grid">
              {available.map((p) => (
                <button
                  key={p.id}
                  className="look-piece"
                  aria-label={'Add ' + p.name}
                  onClick={() => {
                    setIds([...ids, p.id]);
                    dialog.current.scrollTop = 0;
                  }}
                >
                  <img loading="lazy" src={'/assets/' + p.image} alt="" />
                  <strong>{p.name}</strong>
                  <small>
                    + Add · {p.id}
                    {!p.stock || p.price == null ? ' · Unavailable' : ''}
                  </small>
                </button>
              ))}
            </div>
            {!available.length && <p>No matching pieces.</p>}
          </>
        ) : (
          <p>Remove a piece to add another.</p>
        )}
      </div>
      <div className="look-save">
        <small role="status">{error || 'Choose 2–5 pieces.'}</small>
        <button className="text-button" onClick={onClose}>
          Cancel
        </button>
        <Button
          disabled={!name.trim() || ids.length < 2 || ids.length > 5}
          onClick={() =>
            onSave({
              id: look.id ?? crypto.randomUUID(),
              name: name.trim(),
              ids,
            })
          }
        >
          Save look
        </Button>
      </div>
    </dialog>
  );
}
