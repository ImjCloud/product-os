import { execFileSync } from 'node:child_process';

const { VERCEL_ENV, VERCEL_GIT_COMMIT_REF, DATABASE_URL, DATABASE_URL_POOLED, PRODUCT_OS_PILOT_DB_HOST } = process.env;
if (VERCEL_ENV !== 'preview' || VERCEL_GIT_COMMIT_REF !== 'pos-pilot') {
  throw new Error('This build is only for the isolated Product OS pilot preview.');
}

const host = DATABASE_URL ? new URL(DATABASE_URL).hostname : '';
if (!host || !host.endsWith('.neon.tech') || host.includes('-pooler') ||
    host !== PRODUCT_OS_PILOT_DB_HOST || DATABASE_URL_POOLED) {
  throw new Error('Pilot migrations require the approved direct Neon database and no pooled override.');
}

execFileSync('npm', ['run', 'db:deploy'], { stdio: 'inherit' });
execFileSync('npm', ['run', 'build'], { stdio: 'inherit' });
