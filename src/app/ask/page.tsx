/**
 * /ask route — Ask-the-Archive (ISS-20260419-022 / S-8 T9).
 *
 * Deep-link/dev fallback so `/ask` URLs survive and the page can be exercised
 * outside the main shell. The main shell exposes memory through Explore only.
 */

'use client';

import { AskArchive } from '@/components/memory';

export default function AskPage() {
  return <AskArchive />;
}
