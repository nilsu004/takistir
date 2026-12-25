import { useState } from 'react';
import { Button, Field, Notice } from '../components.jsx';
import { useStore } from '../Store.jsx';
import { validateProfile } from './model.js';

export function ProfileForm({ user }) {
  const { updateProfile, busy } = useStore();
  // A background refresh may change untouched fields while the customer edits.
  const [edits, setEdits] = useState({});
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const changed = Object.keys(edits).some((key) => edits[key] !== user[key]);

  function input(name) {
    return {
      name,
      value: edits[name] ?? user[name],
      onChange(event) {
        setEdits({ ...edits, [name]: event.target.value });
        setErrors({ ...errors, [name]: '', form: '' });
      },
      'aria-invalid': !!errors[name],
      'aria-describedby': errors[name] ? 'profile-' + name : undefined,
    };
  }
  function feedback(name) {
    return (
      errors[name] && (
        <small className="profile-error" id={'profile-' + name}>
          {errors[name]}
        </small>
      )
    );
  }
  function reset() {
    setEdits({});
    setErrors({});
  }
  async function save(event) {
    event.preventDefault();
    if (!changed || saving || busy) return;
    const { fields, errors } = validateProfile({ ...user, ...edits });
    setErrors(errors);
    const invalid = Object.keys(errors)[0];
    if (invalid) {
      event.currentTarget.elements.namedItem(invalid).focus();
      return;
    }
    setSaving(true);
    try {
      const error = await updateProfile(fields);
      if (error) setErrors({ form: error });
      else reset();
    } finally {
      setSaving(false);
    }
  }
  return (
    <form className="panel profile-form" onSubmit={save} noValidate>
      <div className="profile-heading">
        <h2>Personal details</h2>
        <span>Account ID: {user.id}</span>
      </div>
      <fieldset disabled={saving}>
        <div>
          <Field
            label="Full name"
            {...input('name')}
            autoComplete="name"
            required
            maxLength={160}
          />
          {feedback('name')}
        </div>
        <div>
          <Field
            label="Email"
            {...input('email')}
            type="email"
            autoComplete="email"
            required
            maxLength={254}
          />
          {feedback('email')}
        </div>
        <div className="profile-address">
          <label className="field">
            <span>Home address</span>
            <textarea
              {...input('home')}
              autoComplete="street-address"
              maxLength={500}
              rows={3}
            />
          </label>
          {feedback('home')}
        </div>
        {user.role === 'customer' && (
          <div>
            <Field
              label="Tax ID (optional, shown on new invoices)"
              {...input('taxId')}
              autoComplete="off"
              maxLength={40}
            />
            {feedback('taxId')}
          </div>
        )}
      </fieldset>
      {errors.form && <Notice error>{errors.form}</Notice>}
      <div className="button-row">
        <Button type="submit" disabled={!changed || saving}>
          {saving ? 'Saving…' : 'Save changes'}
        </Button>
        {Object.keys(edits).length > 0 && (
          <button
            type="button"
            className="text-button"
            onClick={reset}
            disabled={saving}
          >
            Discard changes
          </button>
        )}
      </div>
    </form>
  );
}
