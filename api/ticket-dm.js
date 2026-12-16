// Ticket notifications — both directions, plus the unread counters behind the
// dashboard badge.
//
// This route deliberately carries all three jobs. api/ already sits at 11 of
// the 12 functions Vercel Hobby allows, so a separate endpoint for the
// customer→staff direction would spend the last slot on a variant of what this
// file already does.
//
// Who may call what is decided from the verified ID token, never from the body:
//   • the ticket owner   → posts a quiet note in the staff channel
//   • a mod (not owner)  → DMs the customer
//   • either side        → action 'seen' clears its own unread counter
//
// Discord pings are throttled per ticket. The unread counters are not: the
// badge has to be exact, it is just a number on a button.
import admin from 'firebase-admin';

function getAdmin() {
  if (!admin.apps.length) {
    admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
  }
  return admin;
}

const API = 'https://discord.com/api/v10';
const BOT = () => `Bot ${process.env.DISCORD_BOT_TOKEN}`;
const SHOP = () => process.env.DISCORD_REDIRECT_URI || 'https://vsx-order-desk.vercel.app';

// Same staff channel as pay-hint and support-ping.
const STAFF_CHANNEL = '1518924255461642240';

const DM_THROTTLE_MS = 15 * 60 * 1000;   // team reply → customer DM
const STAFF_THROTTLE_MS = 3 * 60 * 1000; // customer message → staff channel

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
  try {
    const authz = req.headers.authorization || '';
    const idToken = authz.startsWith('Bearer ') ? authz.slice(7) : null;
    if (!idToken) return res.status(401).json({ error: 'no token' });
    const decoded = await getAdmin().auth().verifyIdToken(idToken);

    const { ticketId, action } = req.body || {};
    if (!ticketId) return res.status(400).json({ error: 'ticketId required' });

    const db = getAdmin().firestore();
    const ref = db.collection('tickets').doc(String(ticketId));
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: 'ticket not found' });

    const t = snap.data() || {};
    const isMod = decoded.mod === true || decoded.admin === true;
    const isOwner = t.userId === decoded.uid;
    if (!isMod && !isOwner) return res.status(403).json({ error: 'not your ticket' });

    const FieldValue = admin.firestore.FieldValue;

    // --- 'seen' ---------------------------------------------------------
    // Clears the caller's own counter. This lives here rather than in the
    // client because the Firestore rules only let an owner write to a ticket
    // while it is still awaiting payment — a customer could not clear their
    // badge on a ticket that has already been paid.
    if (action === 'seen') {
      const field = isOwner ? 'unread.customer' : 'unread.team';
      await ref.update({ [field]: 0 });
      return res.json({ ok: true, cleared: isOwner ? 'customer' : 'team' });
    }

    // --- customer wrote → staff channel ---------------------------------
    if (isOwner && !isMod) {
      await ref.set({ unread: { team: FieldValue.increment(1) } }, { merge: true });

      const last = t.lastCustomerPingAt?.toMillis ? t.lastCustomerPingAt.toMillis() : 0;
      if (Date.now() - last < STAFF_THROTTLE_MS) return res.json({ sent: false, reason: 'throttled' });
      await ref.set({ lastCustomerPingAt: FieldValue.serverTimestamp() }, { merge: true });

      // No @here: that is reserved for an explicit support request. No amounts,
      // no addresses, and never the message body — whoever picks this up reads
      // it in the Order Desk.
      const content =
        `\uD83D\uDCAC **New customer message** \u00b7 Ticket \`#${String(ticketId).slice(0, 6)}\` \u00b7 ${t.userTag || '\u2014'}\n` +
        `${SHOP()}/admin`;

      let sent = false;
      try {
        const r = await fetch(`${API}/channels/${STAFF_CHANNEL}/messages`, {
          method: 'POST',
          headers: { Authorization: BOT(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
        });
        sent = r.ok;
      } catch (_) { /* non-fatal — the message is already in the ticket */ }

      return res.json({ sent });
    }

    // --- team wrote → customer DM ---------------------------------------
    if (isOwner) return res.json({ sent: false, reason: 'self' });

    const customerId = t.userId;
    if (!customerId) return res.status(400).json({ error: 'ticket has no user' });

    await ref.set({ unread: { customer: FieldValue.increment(1) } }, { merge: true });

    const last = t.lastModDmAt?.toMillis ? t.lastModDmAt.toMillis() : 0;
    if (Date.now() - last < DM_THROTTLE_MS) return res.json({ sent: false, reason: 'throttled' });
    // Reserve the slot first so two quick replies cannot both send.
    await ref.set({ lastModDmAt: FieldValue.serverTimestamp() }, { merge: true });

    const content =
      `A new message has been sent in the support ticket.\n\n` +
      `${SHOP()}/ticket/${ticketId}`;

    let sent = false;
    try {
      const dmCh = await fetch(`${API}/users/@me/channels`, {
        method: 'POST', headers: { Authorization: BOT(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipient_id: customerId }),
      });
      if (dmCh.ok) {
        const c = await dmCh.json();
        const m = await fetch(`${API}/channels/${c.id}/messages`, {
          method: 'POST', headers: { Authorization: BOT(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ content }),
        });
        sent = m.ok;
      }
    } catch (_) { /* customer may have DMs closed — the badge is the fallback */ }

    res.json({ sent });
  } catch (e) {
    res.status(500).json({ error: e.message || 'ticket notify failed' });
  }
}
