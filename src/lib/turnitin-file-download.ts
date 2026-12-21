/** Save the bytes locally so cross-origin Content-Disposition cannot rename the file.
 * Some mobile browsers keep percent escapes from the storage attachment header.
 */
export async function downloadTurnitinFile(file: { url: string; filename: string }) {
  const pilotPrefix = "data:application/octet-stream;base64,";
  let blob: Blob;
  if (file.url.startsWith(pilotPrefix)) {
    const raw = atob(file.url.slice(pilotPrefix.length));
    blob = new Blob([Uint8Array.from(raw, (character) => character.charCodeAt(0))]);
  } else {
    const response = await fetch(file.url, { credentials: "omit", referrerPolicy: "no-referrer" });
    if (!response.ok) throw new Error("Could not download this file. Please try again.");
    blob = await response.blob();
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.filename;
  link.rel = "noopener";
  link.style.display = "none";
  try {
    document.body.appendChild(link);
    link.click();
  } finally {
    link.remove();
    // Safari needs the URL to remain valid until it starts the download.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}
