BEGIN;

CREATE TABLE looks (
    id SERIAL PRIMARY KEY,
    name VARCHAR(60) NOT NULL CHECK (btrim(name) <> '')
);

CREATE TABLE look_items (
    look_id INTEGER NOT NULL REFERENCES looks(id) ON DELETE CASCADE,
    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 5),
    PRIMARY KEY (look_id, product_id),
    UNIQUE (look_id, position)
);

COMMIT;
