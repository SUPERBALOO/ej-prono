This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

## Configuration Supabase

Le module Biathlon (`/biathlon`) nécessite également la migration
[`supabase/biathlon.sql`](supabase/biathlon.sql), puis
[`supabase/biathlon_ibu.sql`](supabase/biathlon_ibu.sql). L’import IBU utilise la
clé publique et peut être planifié par Supabase Cron, y compris avec Vercel Hobby.
Les règles, la configuration de la tâche et le fonctionnement
administrateur sont décrits dans [`docs/biathlon.md`](docs/biathlon.md).

La page de profil utilise un bucket Storage public pour les avatars.
Exécutez [`supabase/avatar_storage.sql`](supabase/avatar_storage.sql) dans
l’éditeur SQL Supabase afin de créer le bucket `avatars`, sa limite de 5 Mo
et les politiques qui restreignent chaque utilisateur à son propre dossier.

Le nom du bucket peut être personnalisé dans `.env.local` :

```bash
NEXT_PUBLIC_SUPABASE_AVATARS_BUCKET=avatars
```

Si vous utilisez un autre nom, remplacez également `avatars` dans le script
SQL avant de l’exécuter.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
