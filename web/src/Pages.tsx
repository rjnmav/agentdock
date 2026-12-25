import { ArrowClockwise, ArrowLeft } from '@phosphor-icons/react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { PROVIDER_NAMES, type Usage } from '../../shared/protocol.ts';
import { api, message } from './api.ts';

const Page = ({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) => (
  <main className="pane"><header className="bar"><a className="icon-btn back" href="#/" aria-label="Back to chats"><ArrowLeft /></a><div className="bar-text"><h1>{title}</h1></div>{action}</header><div className="scroll"><div className="form">{children}</div></div></main>
);

export function UsagePage() {
  const [usage, setUsage] = useState<Usage[] | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const load = useCallback(() => { setBusy(true); setError(''); api<Usage[]>('usage').then(setUsage, e => setError(message(e))).finally(() => setBusy(false)); }, []);
  useEffect(load, [load]);
  return (
    <Page title="Usage limits" action={<button className="icon-btn" aria-label="Refresh" disabled={busy} onClick={load}><ArrowClockwise className={busy ? 'spin' : ''} /></button>}>
      {error && <p className="error" role="alert">{error}</p>}
      {!usage && !error && <p className="muted">Asking each agent…</p>}
      {usage && !usage.length && <p className="muted">No agents were found on the computer.</p>}
      {usage?.map(u => (
        <section key={u.provider} className="usage">
          <h2>{PROVIDER_NAMES[u.provider]}{u.plan && <small>{u.plan} plan</small>}</h2>
          {u.error && <p className="muted">Not available: {u.error}</p>}
          {u.windows.map(w => { const pct = Math.round(w.usedPercent); return (
            <div key={w.label} className="meter-row">
              <div><span>{w.label}</span><span className="num">{pct}% used</span></div>
              <div className={`meter ${pct >= 90 ? 'high' : pct >= 75 ? 'mid' : ''}`} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={`${PROVIDER_NAMES[u.provider]}, ${w.label}`}><i style={{ width: `${Math.min(100, pct)}%` }} /></div>
              {w.resetsAt && <small>Resets {new Date(w.resetsAt).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</small>}
            </div>); })}
        </section>
      ))}
    </Page>
  );
}

export function SettingsPage() {
  const [tg, setTg] = useState<{ hasToken: boolean; username: string; linked: boolean; error: string; mutedUntil: number | null; notify: { limits: boolean; reminders: boolean; computer: boolean; summary: boolean; summaryAt: string } } | null>(null), [link, setLink] = useState(''), [error, setError] = useState('');
  const save = (change: object) => { setError(''); setTg(t => t && { ...t, notify: { ...t.notify, ...change } }); api('telegram/notify', change).then(setTg, e => setError(message(e))); };
  useEffect(() => { const f = () => api('telegram').then(setTg, e => setError(message(e))); f(); const t = setInterval(f, 4000); return () => clearInterval(t); }, []);
  return (
    <Page title="Settings">
      <section><h2>Telegram</h2>
        {error && <p className="error" role="alert">{error}</p>}
        {tg && !tg.hasToken && <p>No bot yet. Put the token from @BotFather in <code>~/.config/agentdock/config.json</code>, as <code>telegram.token</code>.</p>}
        {tg?.error && <p className="error">{tg.error}</p>}
        {tg?.hasToken && !tg.error && !tg.username && <p className="muted">Connecting to the bot…</p>}
        {tg?.username && <p>{tg.linked ? `Linked to @${tg.username}. Alerts are sent only when no page is on screen.` : `Bot found: @${tg.username}. Link it to your account to get alerts.`}</p>}
        {tg?.username && (link ? <p><a className="btn primary" href={link} target="_blank" rel="noreferrer">Open Telegram and press Start</a></p>
          : <p><button className="btn" onClick={() => api('telegram/link', {}).then(r => setLink(r.link), e => setError(message(e)))}>{tg.linked ? 'Link a different account' : 'Link my account'}</button></p>)}
        {tg?.linked && <fieldset className="notify"><legend>Also send me</legend>
          {tg.mutedUntil && <p className="warning">Alerts are muted until {new Date(tg.mutedUntil).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })}. Send /unmute to the bot to turn them back on.</p>}
          {([['limits', 'Usage limit warnings at 80%, and when they reset'], ['reminders', 'A reminder when a request has waited 30 minutes'], ['computer', 'AgentDock restarted, or the disk is nearly full'], ['summary', 'A daily summary']] as const).map(([k, label]) =>
            <label key={k} className="check"><input type="checkbox" checked={tg.notify[k]} onChange={e => save({ [k]: e.target.checked })} />{label}</label>)}
          {tg.notify.summary && <label className="field"><span>Send the summary at</span><input type="time" key={tg.notify.summaryAt} defaultValue={tg.notify.summaryAt} onBlur={e => { if (e.target.value && e.target.value !== tg.notify.summaryAt) save({ summaryAt: e.target.value }); }} /></label>}
        </fieldset>}
        {link && <p className="muted">This link works once, for 10 minutes.</p>}
      </section>
      <section><h2>Password</h2><p>To change it, run <code>agentdock setup</code> on the computer (or <code>npm run setup</code> in a copy of the source). That signs out every device.</p></section>
      <section><button className="btn danger" onClick={() => api('logout', {}).finally(() => window.dispatchEvent(new Event('signed-out')))}>Log out on this device</button></section>
    </Page>
  );
}

export function Login({ passwordSet, needsCode, onDone }: { passwordSet: boolean; needsCode: boolean; onDone(): void }) {
  const [password, setPassword] = useState(''), [code, setCode] = useState(''), [show, setShow] = useState(false), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  return (
    <main className="login"><img src="/icon.svg" alt="" width="56" height="56" /><h1>AgentDock</h1>
      {passwordSet ? <form onSubmit={e => { e.preventDefault(); setBusy(true); setError(''); api('login', { password, code }).then(onDone, e => setError(message(e))).finally(() => setBusy(false)); }}>
        <label className="field"><span>Password</span><input type={show ? 'text' : 'password'} autoComplete="current-password" autoFocus value={password} onChange={e => setPassword(e.target.value)} aria-describedby="login-error" /></label>
        <label className="check"><input type="checkbox" checked={show} onChange={e => setShow(e.target.checked)} />Show password</label>
        {needsCode && <label className="field"><span>Code from your authenticator app</span><input inputMode="numeric" autoComplete="one-time-code" maxLength={7} value={code} onChange={e => setCode(e.target.value)} aria-describedby="login-error" /></label>}
        <p className="error" id="login-error" role="alert">{error}</p>
        <button className="btn primary wide" disabled={!password || (needsCode && code.replace(/\s/g, '').length !== 6) || busy}>{busy ? 'Checking…' : 'Log in'}</button>
      </form> : <p>No password is set yet. On the computer, run <code>agentdock setup</code> (or <code>npm run setup</code> in a copy of the source), then reload this page.</p>}
    </main>
  );
}
