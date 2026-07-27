import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { apiErrorMessage } from '../lib/api';
import { ErrorBanner } from '../components/Feedback';

export function SignupPage() {
  const { signup } = useAuth();
  const navigate = useNavigate();

  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await signup({ firstName, lastName, email, password });
      navigate('/');
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto max-w-sm px-6 py-16">
      <h1 className="text-2xl font-semibold text-white">Create an account</h1>
      <p className="mt-1 text-sm text-neutral-400">Every new account is a CUSTOMER — that's auth-service's default.</p>

      <form onSubmit={handleSubmit} className="mt-8 flex flex-col gap-4">
        {error && <ErrorBanner message={error} />}

        <div className="flex gap-3">
          <label className="flex flex-1 flex-col gap-1.5 text-sm text-neutral-300">
            First name
            <input
              required
              value={firstName}
              onChange={(e) => setFirstName(e.target.value)}
              className="rounded-md border border-white/10 bg-white/5 px-3 py-2 text-white outline-none focus:border-orange-500"
            />
          </label>
          <label className="flex flex-1 flex-col gap-1.5 text-sm text-neutral-300">
            Last name
            <input
              required
              value={lastName}
              onChange={(e) => setLastName(e.target.value)}
              className="rounded-md border border-white/10 bg-white/5 px-3 py-2 text-white outline-none focus:border-orange-500"
            />
          </label>
        </div>

        <label className="flex flex-col gap-1.5 text-sm text-neutral-300">
          Email
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="rounded-md border border-white/10 bg-white/5 px-3 py-2 text-white outline-none focus:border-orange-500"
          />
        </label>

        <label className="flex flex-col gap-1.5 text-sm text-neutral-300">
          Password
          <input
            type="password"
            required
            minLength={8}
            maxLength={72}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="rounded-md border border-white/10 bg-white/5 px-3 py-2 text-white outline-none focus:border-orange-500"
          />
          <span className="text-xs text-neutral-500">8-72 characters</span>
        </label>

        <button
          type="submit"
          disabled={submitting}
          className="mt-2 rounded-md bg-orange-500 px-4 py-2 font-medium text-white transition hover:bg-orange-400 disabled:opacity-50"
        >
          {submitting ? 'Creating account…' : 'Sign up'}
        </button>
      </form>

      <p className="mt-6 text-sm text-neutral-500">
        Already have an account?{' '}
        <Link to="/login" className="text-orange-400 hover:underline">
          Log in
        </Link>
      </p>
    </div>
  );
}
