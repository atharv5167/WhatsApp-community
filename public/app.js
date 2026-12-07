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

$('generate').addEventListener('click', async () => {
  const button = $('generate');
  $('status').textContent = 'Fetching and extracting the source…'; button.disabled = true;
  try {
    const response = await fetch('/api/generate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: $('url').value.trim(), title: $('title').value.trim(), category: $('category').value }) });
    const body = await response.json(); if (!response.ok) throw new Error(body.error || 'Generation failed');
    renderCaption(body.caption); $('provider').textContent = body.provider; $('result-title').textContent = body.data.title; $('result').classList.remove('hidden'); $('status').textContent = `Generated using ${body.provider}.`;
    if (!imageDataUrl && body.data.imageUrl) { $('preview-img').src = body.data.imageUrl; $('preview-image').classList.remove('hidden'); }
    window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });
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

