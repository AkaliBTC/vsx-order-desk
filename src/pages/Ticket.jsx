import { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { useParams, useNavigate } from 'react-router-dom';
import {
  doc, onSnapshot, updateDoc, collection, addDoc, query, orderBy, serverTimestamp,
} from 'firebase/firestore';
import { db, auth } from '../firebase';
import { useAuth } from '../auth';
import { PAYMENT, fmt } from '../data';
import { postProofImage, postPayHint, postSupportPing, notifyTicket, markTicketSeen } from '../lib';

export default function Ticket() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const [ticket, setTicket] = useState(undefined);

  // Robust subscription: errors (e.g. a brief auth/token hiccup while you tab away to
  // pay) must NOT blank the ticket, and we re-subscribe when the tab regains focus.
  useEffect(() => {
    let unsub = () => {};
    const subscribe = () => {
      unsub();
      unsub = onSnapshot(
        doc(db, 'tickets', id),
        (s) => setTicket(s.exists() ? { id: s.id, ...s.data() } : null),
        (err) => { console.warn('ticket listener error:', err?.code || err); }, // transient — keep current view
      );
    };
    subscribe();
    const onVisible = () => { if (document.visibilityState === 'visible') subscribe(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
      unsub();
    };
  }, [id, user?.uid]);

  if (ticket === undefined) return <div className="shell" style={{ paddingTop: 40 }}>Loading…</div>;
  if (ticket === null) return <div className="shell" style={{ paddingTop: 40 }}>Ticket not found.</div>;

  return (
    <div className="shell cols-ticket">
      <div style={{ display: 'grid', gap: 20 }}>
        {(ticket.status === 'closed' || ticket.status === 'paid') && (
          <div className="card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, borderColor: 'var(--vsx-gold-2)' }}>
            <div>
              <p className="eyebrow" style={{ margin: 0 }}>All done 🤍</p>
              <p style={{ fontSize: 13, color: 'var(--vsx-muted)', margin: '4px 0 0' }}>This order is complete. Head back to the shop anytime.</p>
            </div>
            <button className="btn" style={{ flexShrink: 0 }} onClick={() => navigate('/')}>← Back to shop</button>
          </div>
        )}
        <Summary ticket={ticket} />
        <Payment ticket={ticket} />
      </div>
      <Chat ticket={ticket} user={user} />
    </div>
  );
}

function StatusTag({ status }) {
  const map = {
    awaiting_payment: ['warn', 'Awaiting payment'],
    paid: ['ok', 'Paid'],
    closed: ['gold', 'Closed'],
  };
  const [cls, label] = map[status] || ['', status];
  return <span className={`tag ${cls}`}>{label}</span>;
}

function Summary({ ticket }) {
  return (
    <div className="card">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <p className="eyebrow">Ticket #{ticket.id.slice(0, 6)}</p>
        <StatusTag status={ticket.status} />
      </div>
      <div style={{ marginTop: 14 }}>
        {ticket.items.map((it, i) => (
          <div key={i} style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 0', borderBottom: '1px solid var(--vsx-line)' }}>
            <span>{it.name}</span>
            <span className="mono">{fmt(it.price)}</span>
          </div>
        ))}
        <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 12 }}>
          <span className="eyebrow">Total</span>
          <span className="mono display" style={{ color: 'var(--vsx-gold)', fontSize: 18 }}>{fmt(ticket.total)}</span>
        </div>
      </div>
    </div>
  );
}

function Payment({ ticket }) {
  const p = ticket.payment || {};
  const paid = ticket.status === 'paid' || ticket.status === 'closed';

  const choose = async (method) => {
    const patch = { 'payment.method': method, 'payment.status': 'awaiting' };
    if (method === 'trc20') {
      patch['payment.expectedAmount'] = +Number(ticket.total).toFixed(2);
      patch['payment.address'] = PAYMENT.tronAddress;
    }
    await updateDoc(doc(db, 'tickets', ticket.id), patch);
  };

  const changeMethod = () => updateDoc(doc(db, 'tickets', ticket.id), { 'payment.method': null, 'payment.status': 'unpaid' });

  if (paid) {
    return (
      <motion.div className="card" style={{ textAlign: 'center', padding: '34px 20px' }}
        initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4 }}>
        <motion.div
          initial={{ scale: 0 }} animate={{ scale: 1 }}
          transition={{ type: 'spring', stiffness: 220, damping: 14, delay: 0.05 }}
          style={{ width: 76, height: 76, borderRadius: '50%', margin: '0 auto 16px', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(84,192,138,.12)', border: '2px solid var(--vsx-ok)' }}>
          <motion.svg width="38" height="38" viewBox="0 0 24 24" fill="none" stroke="var(--vsx-ok)" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
            <motion.path d="M20 6L9 17l-5-5"
              initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.4, delay: 0.25, ease: 'easeOut' }} />
          </motion.svg>
        </motion.div>
        <h2 style={{ fontSize: 24, margin: '0 0 6px' }}>Payment confirmed</h2>
        <p style={{ color: 'var(--vsx-muted)', fontSize: 14, margin: 0 }}>
          Thank you! Your order is being processed — your roles and access are on the way.
        </p>
      </motion.div>
    );
  }

  if (!p.method) {
    return (
      <div className="card">
        <p className="eyebrow">Choose payment</p>
        <div style={{ display: 'flex', gap: 12, marginTop: 14 }}>
          <button className="btn-ghost" style={{ flex: 1 }} onClick={() => choose('paypal')}>PayPal</button>
          <button className="btn-ghost" style={{ flex: 1 }} onClick={() => choose('trc20')}>USDT · TRC20</button>
        </div>
      </div>
    );
  }

  return <PaymentInstructions ticket={ticket} onChangeMethod={changeMethod} />;
}

// TRC20 helpers (customer to-do, point 3): network confirmation, QR code,
// and plain-language help for people who have never sent crypto.
function useNetworkConfirmed(ticketId) {
  const key = `vsx-trc20-ok-${ticketId}`;
  const [ok, setOk] = useState(() => { try { return localStorage.getItem(key) === '1'; } catch (_) { return false; } });
  const confirm = () => { setOk(true); try { localStorage.setItem(key, '1'); } catch (_) {} };
  return [ok, confirm];
}

function AddressQr({ address }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    let live = true;
    import('qrcode').then(({ default: QR }) => QR.toDataURL(address, {
      margin: 1, width: 296, errorCorrectionLevel: 'M',
      color: { dark: '#121212', light: '#F6EED6' },
    })).then((url) => { if (live) setSrc(url); }).catch(() => {});
    return () => { live = false; };
  }, [address]);
  if (!src) return <div className="trc-qr" aria-hidden />;
  return <img className="trc-qr" src={src} width={148} height={148} alt="QR code of the TRC20 payment address" />;
}

function NetworkConfirm({ onConfirm }) {
  return (
    <div className="trc-confirm">
      <p className="eyebrow eyebrow-plain" style={{ margin: 0 }}>Before you send</p>
      <p style={{ margin: 0 }}>
        In your wallet or exchange, choose <strong>USDT</strong> and the network <strong>TRON (TRC20)</strong>.
      </p>
      <p style={{ margin: 0, color: 'var(--tx-3)' }}>
        Not Ethereum (ERC20), not BNB Smart Chain (BEP20). USDT sent on another network does not arrive
        and cannot be recovered.
      </p>
      <button type="button" className="btn" style={{ width: '100%' }} onClick={onConfirm}>
        I&rsquo;ll send on TRON (TRC20), show the address
      </button>
    </div>
  );
}

function TronHelp({ amount }) {
  return (
    <details className="trc-help">
      <summary>New to crypto? How to pay</summary>
      <div className="trc-help-body">
        <div>
          <p className="trc-help-h">From an exchange (Binance, Bybit, OKX, Kraken …)</p>
          <p>Withdraw USDT, network TRON (TRC20). You don&rsquo;t need TRX, the exchange takes its fee in USDT.
            Many exchanges subtract that fee from what you send, so check that the amount that arrives
            (often shown as &ldquo;Receive amount&rdquo;) is at least <strong className="mono">{amount.toFixed(2)} USDT</strong>.
            Otherwise the payment can&rsquo;t be confirmed automatically.</p>
        </div>
        <div>
          <p className="trc-help-h">From a wallet (Trust Wallet, TronLink …)</p>
          <p>The network fee is paid in <strong>TRX</strong>, not USDT. Keep a few dollars&rsquo; worth of TRX in the same
            wallet, otherwise the transfer fails. Your wallet shows the exact fee before you confirm.</p>
        </div>
        <div>
          <p className="trc-help-h">Where to find the transaction ID</p>
          <p>Exchange: withdrawal history, look for &ldquo;TxID&rdquo;. Wallet: open the transaction, look for
            &ldquo;Hash&rdquo; or &ldquo;Transaction ID&rdquo;. It&rsquo;s a 64-character code; paste it below.</p>
        </div>
      </div>
    </details>
  );
}

function PaymentInstructions({ ticket, onChangeMethod }) {
  const p = ticket.payment;
  const [cooldown, setCooldown] = useState(15);
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [txId, setTxId] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [verifyErr, setVerifyErr] = useState('');
  const fileRef = useRef();

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  const isTron = p.method === 'trc20';
  const address = isTron ? p.address : PAYMENT.paypalHandle;
  const [netOk, confirmNet] = useNetworkConfirmed(ticket.id);
  const showDetails = !isTron || netOk || ticket.status === 'paid';
  const amount = ticket.total;   // send exactly the total — overpaying is fine, we verify the tx
  const reported = !!p.markedPaidAt || submitting;

  const verifyTx = async () => {
    const hash = txId.trim();
    if (!hash) { setVerifyErr('Paste your transaction ID.'); return; }
    setVerifyErr(''); setVerifying(true);
    try {
      const idToken = await auth.currentUser.getIdToken();
      const r = await fetch('/api/me?action=verifytx', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
        body: JSON.stringify({ ticketId: ticket.id, txHash: hash }),
      });
      const d = await r.json();
      if (!r.ok) { setVerifyErr(d.error || 'Verification failed.'); }
      // on success the ticket flips to "paid" via the live listener — no extra UI needed
    } catch (e) { setVerifyErr('Could not verify right now — please try again.'); }
    setVerifying(false);
  };

  const markPaid = async () => {
    if (reported) return;
    setSubmitting(true);
    const file = fileRef.current?.files?.[0];
    if (file) {
      setUploading(true);
      try {
        await postProofImage({ id: ticket.id, userTag: ticket.userTag, total: ticket.total }, file);
      } catch (e) { console.error('proof', e); }
      setUploading(false);
    }
    await updateDoc(doc(db, 'tickets', ticket.id), {
      'payment.proofSent': !!file,
      'payment.markedPaidAt': serverTimestamp(),
    });
    try {
      const hint = await postPayHint({ id: ticket.id, userTag: ticket.userTag, method: p.method, amount: ticket.total, paid: false });
      await updateDoc(doc(db, 'tickets', ticket.id), {
        'payment.alertError': hint.ok ? null : `${hint.status || ''} ${hint.error || ''} ${hint.detail || ''}`.trim().slice(0, 300),
      });
    } catch (_) {}
  };

  return (
    <div className="card">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <p className="eyebrow">{isTron ? 'USDT · TRC20' : 'PayPal'}</p>
        {!reported && (
          <button onClick={onChangeMethod} style={{ background: 'none', color: 'var(--vsx-muted)', fontSize: 12, padding: 0 }}>← Change method</button>
        )}
      </div>
      <p style={{ color: 'var(--vsx-muted)', fontSize: 14, marginTop: 8 }}>
        {isTron
          ? 'Send the amount below in USDT (TRC20) to the address, then paste your transaction ID to unlock your access automatically. Sending a little more is fine, but requires a manual check by the team.'
          : 'Send the amount to the PayPal account below and attach a proof screenshot.'}
      </p>

      {!showDetails && <NetworkConfirm onConfirm={confirmNet} />}

      {showDetails && (
        <div className={isTron ? 'trc-box' : ''} style={{ background: 'var(--vsx-charcoal-3)', borderRadius: 8, padding: 14, marginTop: 14 }}>
          <div style={{ minWidth: 0 }}>
            <div className="eyebrow">Amount</div>
            <div className="mono display" style={{ fontSize: 22, color: 'var(--vsx-gold)', display: 'flex', alignItems: 'baseline', gap: 12 }}>
              {isTron ? `${amount.toFixed(2)} USDT` : fmt(amount)}
              {isTron && (
                <button onClick={() => navigator.clipboard.writeText(amount.toFixed(2))} style={{ background: 'none', color: 'var(--vsx-gold)', padding: 0, fontSize: 13, fontFamily: 'inherit' }}>Copy</button>
              )}
            </div>
            {isTron && <div className="mono" style={{ fontSize: 11, color: 'var(--tx-3)', marginTop: 4 }}>Network: TRON (TRC20)</div>}
            <div className="eyebrow" style={{ marginTop: 12 }}>{isTron ? 'Address (TRC20)' : 'PayPal'}</div>
            <div className="mono" style={{ wordBreak: 'break-all', display: 'flex', justifyContent: 'space-between', gap: 10 }}>
              <span>{address}</span>
              <button onClick={() => navigator.clipboard.writeText(address)} style={{ background: 'none', color: 'var(--vsx-gold)', padding: 0, flexShrink: 0, whiteSpace: 'nowrap', alignSelf: 'flex-start' }}>Copy</button>
            </div>
          </div>
          {isTron && address && <AddressQr address={address} />}
        </div>
      )}

      {isTron && showDetails && ticket.status !== 'paid' && <TronHelp amount={amount} />}

      {!isTron && !reported && (
        <div style={{ marginTop: 14 }}>
          <label className="eyebrow">Proof screenshot</label>
          <input ref={fileRef} type="file" accept="image/*" style={{ marginTop: 6 }} />
        </div>
      )}

      {isTron && showDetails && ticket.status !== 'paid' && (
        <div style={{ marginTop: 16 }}>
          <label className="eyebrow">Transaction ID</label>
          <input value={txId} onChange={(e) => setTxId(e.target.value)} placeholder="Paste your TRC20 transaction hash"
            style={{ marginTop: 6, width: '100%' }} onKeyDown={(e) => e.key === 'Enter' && verifyTx()} />
          {verifyErr && <p style={{ color: 'var(--vsx-err)', fontSize: 12, marginTop: 8 }}>{verifyErr}</p>}
          <button className="btn" style={{ width: '100%', marginTop: 12 }} disabled={verifying} onClick={verifyTx}>
            {verifying ? 'Verifying on-chain…' : 'Verify payment'}
          </button>
          <p style={{ color: 'var(--vsx-muted)', fontSize: 11, marginTop: 8 }}>
            Access unlocks automatically once the transaction is confirmed on-chain. Just sent it? Give it ~30s.
          </p>
        </div>
      )}

      {!isTron && (reported ? (
        <div style={{ marginTop: 16, background: 'rgba(84,192,138,.10)', border: '1px solid #2e5b46', borderRadius: 10, padding: '14px 16px', display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ color: 'var(--vsx-ok)', fontSize: 18 }}>✓</span>
          <span style={{ color: 'var(--vsx-ok)', fontSize: 14 }}>Payment reported — the team will confirm it shortly. You'll see a confirmation here.</span>
        </div>
      ) : (
        <button className="btn" style={{ width: '100%', marginTop: 16 }} disabled={cooldown > 0 || uploading} onClick={markPaid}>
          {uploading ? 'Sending…' : cooldown > 0 ? `I've paid (${cooldown}s)` : "I've paid"}
        </button>
      ))}

    </div>
  );
}

export function Chat({ ticket, user }) {
  // Support ping. The endpoint enforces the real cooldown; this state only
  // reflects the outcome so the customer is never left guessing.
  const [supportState, setSupportState] = useState('idle'); // idle | sending | sent | wait | error
  const requestSupport = async () => {
    if (supportState === 'sending' || supportState === 'sent') return;
    setSupportState('sending');
    const r = await postSupportPing(ticket.id);
    if (r.ok) setSupportState('sent');
    else if (r.status === 429) setSupportState('wait');
    else setSupportState('error');
  };

  const [messages, setMessages] = useState([]);
  const [text, setText] = useState('');
  const endRef = useRef();

  useEffect(() => {
    const q = query(collection(db, 'tickets', ticket.id, 'messages'), orderBy('at', 'asc'));
    return onSnapshot(q, (s) => setMessages(s.docs.map((d) => ({ id: d.id, ...d.data() }))));
  }, [ticket.id]);

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [messages]);

  // Reading the thread clears this side's badge. Keyed on the message count so
  // a reply arriving while the ticket is open does not leave a stale counter.
  useEffect(() => {
    if (!messages.length) return;
    markTicketSeen(ticket.id);
  }, [ticket.id, messages.length]);

  const send = async () => {
    const body = text.trim();
    if (!body) return;
    setText('');
    await addDoc(collection(db, 'tickets', ticket.id, 'messages'), {
      from: user.isMod ? 'mod' : 'customer',
      authorTag: user.tag,
      body,
      at: serverTimestamp(),
    });
    // Both directions notify. A team reply DMs the customer; a customer message
    // posts a quiet note in the staff channel. Before this, a customer writing
    // here reached Discord through nothing at all.
    await notifyTicket(ticket.id);
  };

  return (
    <div className="card cart-aside" style={{ display: 'flex', flexDirection: 'column', height: 560, position: 'sticky', top: 24 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
        <p className="eyebrow" style={{ margin: 0 }}>Ticket chat</p>
        {!user.isMod && ticket.status !== 'closed' && (
          <button type="button" className="btn-ghost" style={{ padding: '8px 14px', fontSize: 13 }}
            onClick={requestSupport} disabled={supportState === 'sending' || supportState === 'sent'}>
            {supportState === 'sending' ? 'Notifying…' : supportState === 'sent' ? 'Team notified ✓' : 'Contact support'}
          </button>
        )}
      </div>
      {supportState === 'sent' && (
        <p role="status" style={{ margin: '10px 0 0', fontSize: 12, color: 'var(--vsx-ok)' }}>
          The team has been notified and will open this ticket shortly.
        </p>
      )}
      {supportState === 'wait' && (
        <p role="status" style={{ margin: '10px 0 0', fontSize: 12, color: 'var(--tx-3)' }}>
          The team was already notified a moment ago. Write below and they will see it.
        </p>
      )}
      {supportState === 'error' && (
        <p role="status" style={{ margin: '10px 0 0', fontSize: 12, color: 'var(--vsx-err)' }}>
          Could not reach the team right now. Please write a message below instead.
        </p>
      )}
      <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 10, margin: '12px 0' }}>
        {messages.map((m) => {
          const role = m.from; // 'mod' | 'customer' | 'system'
          if (role === 'system') {
            return (
              <div key={m.id} className="mono" style={{ alignSelf: 'center', fontSize: 11, color: 'var(--vsx-muted)', padding: '2px 0' }}>{m.body}</div>
            );
          }
          const isTeam = role === 'mod';
          // Messenger convention: your own side on the right, the other side on
          // the left. Customers see themselves right; staff see the team right.
          const mine = user.isMod ? isTeam : role === 'customer';
          const onRight = mine;
          return (
            <div key={m.id} style={{ alignSelf: onRight ? 'flex-end' : 'flex-start', maxWidth: '78%', display: 'flex', flexDirection: 'column', alignItems: onRight ? 'flex-end' : 'flex-start' }}>
              <div className="mono" style={{ fontSize: 10, color: isTeam ? 'var(--vsx-gold-2)' : 'var(--vsx-muted)', margin: '0 8px 3px' }}>
                {m.authorTag}{isTeam ? ' · Team' : ''}
              </div>
              <div style={{
                background: isTeam ? 'linear-gradient(180deg, rgba(212,175,55,.20), rgba(212,175,55,.10))' : 'var(--vsx-charcoal-3)',
                border: isTeam ? '1px solid var(--vsx-gold-2)' : '1px solid var(--vsx-line)',
                color: 'var(--vsx-offwhite)',
                borderRadius: onRight ? '16px 16px 5px 16px' : '16px 16px 16px 5px',
                padding: '9px 13px', fontSize: 14, lineHeight: 1.45, boxShadow: 'var(--shadow-soft)', wordBreak: 'break-word',
              }}>{m.body}</div>
            </div>
          );
        })}
        <div ref={endRef} />
      </div>
      {ticket.status !== 'closed' && (
        <div style={{ display: 'flex', gap: 8 }}>
          <input value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && send()} placeholder="Message…" />
          <button className="btn" onClick={send}>Send</button>
        </div>
      )}
    </div>
  );
}
