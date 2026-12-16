// Unread ticket messages for the signed-in customer — the number on the
// Dashboard button.
//
// This is the one notification channel that always arrives. A Discord DM fails
// silently if the customer has DMs closed, so the badge is not a nicety, it is
// the fallback path.
//
// Customers only: the team is notified in the staff channel and works out of
// the Admin panel, so there is no reason to make every mod listen to the whole
// tickets collection.
import { useEffect, useState } from 'react';
import { collection, query, where, onSnapshot } from 'firebase/firestore';
import { db } from './firebase';
import { useAuth } from './auth';

export function useUnread() {
  const { user } = useAuth();
  const [count, setCount] = useState(0);

  useEffect(() => {
    if (!user?.uid) { setCount(0); return; }
    // Same single-field query the dashboard already uses — no index needed.
    const q = query(collection(db, 'tickets'), where('userId', '==', user.uid));
    return onSnapshot(
      q,
      (snap) => setCount(snap.docs.reduce((n, d) => n + (Number(d.data()?.unread?.customer) || 0), 0)),
      () => setCount(0),
    );
  }, [user?.uid]);

  return count;
}
