import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';

export function RecordingFor(Corpus: string): Promise<string> {
  return readFile(new URL(`../../tools/corpora/${Corpus}.rec`, import.meta.url), 'utf8');
}

export async function Replay(page: Page, Query: string, Recording: string): Promise<void> {
  await page.route('**/ivan-page.js', async Route => {
    const Response = await Route.fetch();
    // Use the existing replay parser; only stage its input in MEMFS before main.
    const Mount = `\n;(Module.preRun ||= []).push(() => Module.FS.writeFile('/compare.rec', ${JSON.stringify(Recording)}));\n`;
    await Route.fulfill({ response: Response, body: await Response.text() + Mount });
  }, { times: 1 });
  await page.goto('/play/?record=off&sfx=off&music=off&replay=/compare.rec&' + Query);
}
