// Surveille les nouvelles annonces Hiquotroca et envoie une notification ntfy pour chacune.
// Variables : NTFY_TOPIC (obligatoire), DRY_RUN=1 pour afficher au lieu d'envoyer.
import { readFile, writeFile } from 'node:fs/promises';

const API = 'https://hiquotrocaapp.com/Hiquotrocaapp/api';
const SEEN_FILE = new URL('./seen.json', import.meta.url);
const TOPIC = process.env.NTFY_TOPIC;
const DRY_RUN = process.env.DRY_RUN === '1';
const MAX_SINGLE = 10; // au-delà, une seule notif résumé (évite une avalanche si quelque chose change)

if (!TOPIC && !DRY_RUN) throw new Error('NTFY_TOPIC manquant');

async function getJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} sur ${url}`);
  return res.json();
}

// Le fil du site est mélangé et paginé par 20 : on le parcourt en entier, comme le fait le site.
async function fetchAllPosts() {
  const posts = new Map();
  let query = '';
  for (let page = 0; page < 300; page++) {
    const r = await getJson(`${API}/Posts${query}`);
    for (const p of r.posts ?? []) posts.set(p.id, p);
    if (!r.lastPostId || !r.posts?.length) return [...posts.values()];
    query = `?seed=${r.seed}&lastPostId=${r.lastPostId}`;
  }
  throw new Error("Trop de pages : le format de l'API a peut-être changé");
}

async function notify(title, message) {
  if (DRY_RUN) return console.log(`[DRY_RUN] ${title} | ${message}`);
  const res = await fetch('https://ntfy.sh/', {
    method: 'POST',
    body: JSON.stringify({ topic: TOPIC, title, message }),
  });
  if (!res.ok) throw new Error(`ntfy a répondu ${res.status}`);
}

const seen = new Set(JSON.parse(await readFile(SEEN_FILE, 'utf8').catch(() => 'null')) ?? []);
const firstRun = seen.size === 0;
const posts = await fetchAllPosts();
console.log(`${posts.length} annonces dans le fil, ${seen.size} déjà vues`);

if (firstRun) {
  // Premier lancement : on mémorise l'existant sans notifier.
  posts.forEach((p) => seen.add(p.id));
  console.log('Premier lancement : annonces existantes mémorisées, aucune notification.');
} else {
  const fresh = posts.filter((p) => !seen.has(p.id)).sort((a, b) => a.id - b.id);
  console.log(`${fresh.length} nouvelle(s) annonce(s)`);
  if (fresh.length > MAX_SINGLE) {
    await notify(`${fresh.length} nouvelles annonces`, 'Ouvre Hiquotroca pour les voir.');
    fresh.forEach((p) => seen.add(p.id));
  } else if (fresh.length) {
    const categories = new Map((await getJson(`${API}/Categories`)).map((c) => [c.id, c.name]));
    const ids = [...new Set(fresh.map((p) => p.userId))].map((id) => `ids=${id}`).join('&');
    const users = new Map((await getJson(`${API}/Users/v2?${ids}`)).map((u) => [u.id, u]));
    for (const p of fresh) {
      const u = users.get(p.userId);
      const author = u ? `${u.firstName ?? ''} ${u.lastName ?? ''}`.trim() : 'Inconnu';
      const category = categories.get(p.categoryId) ?? 'Sans catégorie';
      try {
        await notify(`Nouvelle annonce : ${p.title}`, `Par ${author} · ${category}`);
        seen.add(p.id); // marquée vue seulement si la notif est partie : sinon on réessaie au prochain passage
      } catch (e) {
        console.error(`Notif échouée pour l'annonce ${p.id} : ${e.message}`);
      }
    }
  }
}

await writeFile(SEEN_FILE, JSON.stringify([...seen].sort((a, b) => a - b)) + '\n');
