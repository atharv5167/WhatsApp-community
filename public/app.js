const $ = (id) => document.getElementById(id);
let imageDataUrl = '';

function setImage(file) {
  if (!file || !file.type.startsWith('image/')) return;
  const reader = new FileReader();
  reader.onload = () => { imageDataUrl = reader.result; $('dropzone').textContent = file.name; $('preview-img').src = imageDataUrl; $('preview-image').classList.remove('hidden'); };
  reader.readAsDataURL(file);
}

function renderCaption(text) {
  const target = $('caption');
  target.replaceChildren();
  const urlPattern = /(https?:\/\/[^\s]+)/g;
  let last = 0;
  for (const match of text.matchAll(urlPattern)) {
    target.append(document.createTextNode(text.slice(last, match.index)));
    const raw = match[0];
    const href = raw.replace(/[),.!?]+$/, '');
    const link = document.createElement('a');
    link.href = href; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.textContent = href;
    target.append(link, document.createTextNode(raw.slice(href.length)));
    last = match.index + raw.length;
  }
  target.append(document.createTextNode(text.slice(last)));
}

$('image').addEventListener('change', e => setImage(e.target.files[0]));
$('dropzone').addEventListener('paste', e => setImage([...e.clipboardData.items].find(i => i.type.startsWith('image/'))?.getAsFile()));
$('dropzone').addEventListener('dragover', e => e.preventDefault());
$('dropzone').addEventListener('drop', e => { e.preventDefault(); setImage(e.dataTransfer.files[0]); });

const pageNames = { hackathon: 'Hackathons', devmeet: 'DevMeets', 'open-source': 'Open Source', resource: 'Resources' };
let activePage = 'hackathon';
let editingPost = null;

function linkifyNode(text) {
  const fragment = document.createDocumentFragment();
  const pattern = /(https?:\/\/[^\s]+)/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    fragment.append(document.createTextNode(text.slice(last, match.index)));
    const raw = match[0]; const href = raw.replace(/[),.!?]+$/, '');
    const link = document.createElement('a'); link.href = href; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.textContent = href;
    fragment.append(link, document.createTextNode(raw.slice(href.length))); last = match.index + raw.length;
  }
  fragment.append(document.createTextNode(text.slice(last))); return fragment;
}

function renderSaved(posts) {
  const list = $('post-list'); list.replaceChildren();
  if (!posts.length) { const empty = document.createElement('p'); empty.className = 'empty'; empty.textContent = 'No saved posts in this page yet.'; list.append(empty); return; }
  for (const post of posts) {
    const card = document.createElement('article'); card.className = 'saved-card';
    if (post.image_url) { const image = document.createElement('img'); image.src = post.image_url; image.alt = post.title; image.loading = 'lazy'; card.append(image); }
    const body = document.createElement('div'); body.className = 'saved-card-body';
    const title = document.createElement('h3'); title.textContent = post.title; body.append(title);
    const caption = document.createElement('div'); caption.className = 'saved-caption'; caption.append(linkifyNode(post.caption)); body.append(caption);
    const actions = document.createElement('div'); actions.className = 'saved-actions';
    const copy = document.createElement('button'); copy.className = 'secondary'; copy.textContent = 'Copy caption'; copy.onclick = async () => { await navigator.clipboard.writeText(post.caption); copy.textContent = 'Copied ✓'; setTimeout(() => copy.textContent = 'Copy caption', 1500); };
    const edit = document.createElement('button'); edit.className = 'edit-button'; edit.textContent = 'Edit'; edit.onclick = () => openEditor(post);
    const remove = document.createElement('button'); remove.className = 'delete-button'; remove.textContent = 'Delete'; remove.onclick = async () => { if (!confirm(`Delete “${post.title}”?`)) return; const response = await fetch(`/api/posts/${post.id}`, { method: 'DELETE' }); if (!response.ok) { alert('Could not delete this post.'); return; } loadPage(activePage); };
    actions.append(copy, edit, remove); body.append(actions); card.append(body); list.append(card);
  }
}

function openEditor(post) {
  editingPost = post; $('edit-title').value = post.title; $('edit-caption').value = post.caption; $('edit-status').textContent = ''; $('edit-dialog').showModal();
}

$('edit-form').addEventListener('submit', async event => {
  event.preventDefault(); if (!editingPost) return;
  $('edit-status').textContent = 'Saving…'; $('save-edit').disabled = true;
  try {
    const response = await fetch(`/api/posts/${editingPost.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: $('edit-title').value, caption: $('edit-caption').value }) });
    if (!response.ok) throw new Error((await response.json()).error || 'Could not save changes');
    $('edit-dialog').close(); loadPage(activePage);
  } catch (error) { $('edit-status').textContent = error.message; } finally { $('save-edit').disabled = false; }
});

async function loadPage(category = activePage) {
  activePage = category; $('page-title').textContent = pageNames[category]; $('saved-status').textContent = 'Loading…';
  document.querySelectorAll('[data-page]').forEach(button => button.classList.toggle('active', button.dataset.page === category));
  try { const response = await fetch(`/api/posts?category=${encodeURIComponent(category)}`); const body = await response.json(); renderSaved(body.posts || []); $('saved-status').textContent = body.configured ? '' : 'Connect Supabase to save posts'; }
  catch (error) { $('saved-status').textContent = error.message; }
}

document.querySelectorAll('[data-page]').forEach(button => button.addEventListener('click', () => loadPage(button.dataset.page)));
loadPage();

$('add-new').addEventListener('click', () => $('new-dialog').showModal());
$('close-new-dialog').addEventListener('click', () => $('new-dialog').close());
document.querySelectorAll('[data-new-category]').forEach(button => button.addEventListener('click', () => {
  const category = button.dataset.newCategory;
  $('category').value = category;
  $('new-dialog').close();
  loadPage(category);
  $('composer').classList.remove('hidden');
  $('composer').scrollIntoView({ behavior: 'smooth', block: 'start' });
}));

function resetComposer() {
  $('url').value = '';
  $('title').value = '';
  $('image').value = '';
  $('dropzone').textContent = 'Paste an image here or drop one into this area';
  $('status').textContent = '';
  imageDataUrl = '';
  $('preview-img').removeAttribute('src');
  $('preview-image').classList.add('hidden');
  $('composer').classList.add('hidden');
  $('result').classList.add('hidden');
}
$('close-composer').addEventListener('click', () => $('composer').classList.add('hidden'));

$('generate').addEventListener('click', async () => {
  const button = $('generate');
  $('status').textContent = 'Fetching and extracting the source…'; button.disabled = true;
  try {
    const response = await fetch('/api/generate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: $('url').value.trim(), title: $('title').value.trim(), category: $('category').value, imageDataUrl }) });
    const body = await response.json(); if (!response.ok) throw new Error(body.error || 'Generation failed');
    renderCaption(body.caption); $('provider').textContent = body.provider; $('result-title').textContent = body.data.title; $('result').classList.remove('hidden'); $('status').textContent = body.persistence?.saved ? `Generated and saved using ${body.provider}.` : `Generated using ${body.provider}; not saved: ${body.persistence?.reason || 'Supabase unavailable'}`;
    if (!imageDataUrl && body.data.imageUrl) { $('preview-img').src = body.data.imageUrl; $('preview-image').classList.remove('hidden'); }
    const savedCategory = $('category').value;
    loadPage(savedCategory);
    if (body.persistence?.saved) {
      resetComposer();
      document.querySelector('.saved-section').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  } catch (error) { $('status').textContent = error.message; } finally { button.disabled = false; }
});

async function imageFile() {
  if (!imageDataUrl) return null;
  return await (await fetch(imageDataUrl)).blob();
}

$('copy-caption').addEventListener('click', async () => {
  await navigator.clipboard.writeText($('caption').textContent); $('copy-caption').textContent = 'Caption copied ✓'; setTimeout(() => $('copy-caption').textContent = 'Copy caption', 1800);
});

$('copy').addEventListener('click', async () => {
  try {
    const fileBlob = await imageFile();
    if (!fileBlob || !navigator.clipboard?.write || !window.ClipboardItem) throw new Error('No image available');
    await navigator.clipboard.write([new ClipboardItem({ [fileBlob.type]: fileBlob })]); $('status').textContent = 'Image copied. Use Copy caption to copy the text.';
  } catch { await navigator.clipboard.writeText($('caption').textContent); $('status').textContent = 'Caption copied. Upload an image to copy the image itself.'; }
});

