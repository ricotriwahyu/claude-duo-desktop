<div align="center">

<img src="app-icon.png" width="96" alt="Claude Duo" />

# Claude Duo

**Satu jendela desktop untuk beberapa akun claude.ai, plus Claude lewat API dengan server MCP apa pun.**

![Platform](https://img.shields.io/badge/platform-Windows-0078D6)
![Electron](https://img.shields.io/badge/Electron-39-47848F)
![Version](https://img.shields.io/badge/version-1.0.0-c96442)

</div>

> [!NOTE]
> Proyek pribadi yang **tidak resmi** dan **tidak berafiliasi dengan Anthropic**. "Claude" adalah
> merek milik Anthropic. Tab profil hanya menampilkan claude.ai apa adanya, dan tab API memakai
> Anthropic API resmi dengan API key milik pengguna sendiri.

---

## Fitur

### Tab profil claude.ai

- Beberapa akun claude.ai dalam satu jendela. Tiap profil punya cookie dan login sendiri yang tersimpan.
- Pindah akun dengan satu klik atau `Ctrl+1…9`.
- Semua fitur claude.ai versi web tetap ada: Projects, Artifacts, upload file, dan riwayat chat.
- Link keluar dari claude.ai dibuka di browser biasa.

### Tab ⚡ API + MCP

- Chat dengan **Claude Opus 5.5, Sonnet 5.5, Haiku 5.5** lewat Anthropic API, dengan pilihan *effort*.
- **Server MCP apa pun**: lokal (stdio) atau remote (Streamable HTTP). Formatnya sama dengan
  `claude_desktop_config.json`, jadi bisa langsung disalin.
- **Setiap pemanggilan tool minta izin**: izinkan sekali, selalu izinkan, atau tolak.
- Streaming jawaban, ringkasan pemikiran, markdown dan tabel.
- Lampiran gambar, PDF, dan file teks lewat klik, tempel, atau seret.
- Riwayat chat tersimpan lokal. API key dienkripsi dengan Windows DPAPI.

<p align="center">
  <img src="docs/tool-approval.png" width="49%" alt="Persetujuan tool MCP" />
  <img src="docs/api-mcp.png" width="49%" alt="Hasil tool MCP di chat" />
</p>

### Lainnya

- `Ctrl+Alt+Space` memunculkan atau menyembunyikan jendela dari mana saja.
- Ukuran dan posisi jendela serta tab terakhir diingat.
- Server MCP ikut dimatikan saat app ditutup, termasuk proses `npx`/`uvx`.

## Perbandingan dengan Claude Desktop resmi

| | Claude Desktop resmi | Claude Duo |
|---|:---:|:---:|
| Banyak akun, pindah satu klik | ❌ | ✅ |
| MCP lokal | ✅ | ✅ (tab API) |
| MCP memakai kuota Free/Pro | ✅ | ❌ (MCP di tab API, bayar per token) |
| Pilih model dan effort bebas | sesuai paket | ✅ |
| Desktop Extensions, Claude Code, Cowork | ✅ | ❌ |
| Update otomatis | ✅ | ❌ |

> Butuh MCP **tanpa biaya API**? Pakai Claude Desktop resmi. Claude Duo melengkapinya untuk
> multi-akun dan untuk MCP lewat API.

## Instalasi

Unduh dari halaman [**Releases**](https://github.com/ricotriwahyu/claude-duo-desktop/releases/latest):

- `Claude Duo Setup 1.0.0.exe`: installer
- `Claude-Duo-Portable-1.0.0.exe`: langsung jalan tanpa install

Windows SmartScreen mungkin memperingatkan karena file `.exe`-nya belum ditandatangani. Klik
**More info → Run anyway**.

## Memakai tab API + MCP

1. Buat API key di [console.anthropic.com](https://console.anthropic.com/settings/keys) dan isi saldonya.
2. Buka tab **⚡ API + MCP** (`Ctrl+0`), lalu **⚙ Pengaturan**, dan tempel API key-nya.
3. Klik **MCP** di kiri bawah, lalu **Edit mcp.json**:

```json
{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "C:\\Users\\Kamu\\Documents"]
    },
    "blender": {
      "command": "uvx",
      "args": ["blender-mcp"]
    },
    "remote-contoh": {
      "url": "https://contoh.com/mcp",
      "headers": { "Authorization": "Bearer ..." }
    }
  }
}
```

4. Klik **Muat ulang**. Titik hijau berarti server tersambung.

- Nama yang diawali `_`, atau `"disabled": true`, tidak dijalankan.
- Biaya mengikuti harga token model yang dipilih. Pemakaian token terakhir tampil di samping
  pilihan effort.

## Pintasan keyboard

| Tombol | Aksi |
|---|---|
| `Ctrl+0` | Tab API + MCP |
| `Ctrl+1` … `Ctrl+9` | Profil ke-1 … ke-9 |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | Profil berikutnya / sebelumnya |
| `Ctrl+R` | Muat ulang tab aktif |
| `Ctrl+Alt+Space` | Munculkan atau sembunyikan jendela |
| Klik dua kali tab | Ganti nama profil |
| Klik kanan tab | Hapus profil |

## Data dan privasi

Semua data tersimpan lokal di `%APPDATA%\claude-duo\`:

| Lokasi | Isi |
|---|---|
| `duo.json` | daftar profil, tab terakhir, posisi jendela |
| `Partitions\p-*` | login dan cookie tiap profil claude.ai |
| `api\settings.json` | model, effort, system prompt, API key (terenkripsi) |
| `api\mcp.json` | daftar server MCP |
| `api\chats\` | riwayat chat tab API |

Tidak ada telemetri. Data hanya dikirim ke claude.ai (tab profil), ke `api.anthropic.com` (tab API),
dan ke server MCP yang kamu pasang sendiri.

## Pengembangan

Kebutuhan: Node.js 20 atau yang lebih baru.

```powershell
git clone https://github.com/ricotriwahyu/claude-duo-desktop.git
cd claude-duo-desktop
npm install
npm start        # jalankan dalam mode pengembangan
npm run dist     # build installer dan portable ke dist\
```

Struktur:

```
src/
  main.js          jendela utama, tab profil, pintasan
  preload.js       jembatan IPC untuk tab bar
  api-preload.js   jembatan IPC untuk tab API
  api/
    chat.js        loop chat: streaming, tool use, persetujuan
    mcp.js         koneksi ke server MCP (stdio dan HTTP)
    store.js       pengaturan, API key terenkripsi, riwayat chat
    index.js       handler IPC tab API
ui/
  index.html, app.js, style.css   tab bar dan halaman sambutan
  api.html, api.js, api.css       antarmuka chat API + MCP
```

<details>
<summary>Electron gagal terpasang saat <code>npm install</code>?</summary>

Ekstrak zip Electron dari `%LOCALAPPDATA%\electron\Cache` ke `node_modules\electron\dist`,
lalu tulis `electron.exe` ke `node_modules\electron\path.txt`.
</details>
