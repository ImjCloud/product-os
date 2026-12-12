'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import ConversationsPanel from './ConversationsPanel';

type Member = { userId: string; user: { id: string; name: string | null; email: string } };

export default function ExecutiveProjectConversations({ organisationId, productId, token, userId, canWrite }: {
  organisationId: string; productId: string; token: string; userId: string; canWrite: boolean;
}) {
  const [members, setMembers] = useState<Member[]>([]);
  useEffect(() => {
    if (!canWrite) return;
    const controller = new AbortController();
    api<Member[]>(`/organisations/${organisationId}/members`, { signal: controller.signal }, organisationId, token)
      .then(items => { if (!controller.signal.aborted) setMembers(items); })
      .catch(() => { if (!controller.signal.aborted) setMembers([]); });
    return () => controller.abort();
  }, [organisationId, token, canWrite]);
  return <ConversationsPanel organisationId={organisationId} productId={productId} token={token}
    userId={userId} canWrite={canWrite} members={members}/>;
}
