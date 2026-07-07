# ArkTik

ArkTik adalah web aplikasi sederhana berbasis single-page application (SPA) untuk membantu tim liputan memeriksa, memilah, dan menyiapkan foto sebelum masuk ke arsip utama. Aplikasi ini dibuat sebagai ruang kerja internal yang berjalan penuh di sisi client, tanpa backend dan tanpa database server.

## Tujuan

ArkTik dipakai untuk:

- menerima unggahan foto dari pengguna internal,
- menandai foto yang lolos sortir dan foto yang perlu dikarantina,
- membantu pemeriksaan foto blur, redundan, atau kurang layak pakai,
- memberi detail foto secara lengkap lewat pop up,
- menyimpan data sementara di browser selama sesi kerja berlangsung.

## Fitur Utama

- Upload banyak foto sekaligus.
- Penandaan otomatis berdasarkan analisis gambar.
- Pemilahan ke dua status utama:
  - Lolos sortir
  - Karantina
- Pencarian foto berdasarkan nama file, kelompok, atau metadata sesi.
- Pop up detail foto untuk melihat skor, alasan flag, dimensi asli, dan metadata kegiatan.
- Aksi cepat pada foto karantina:
  - Kembalikan ke lolos sortir
  - Hapus dari ruang kerja
- Export foto lolos sortir per folder menjadi file ZIP.
- Bersihkan seluruh sesi kerja atau karantina sesuai kebutuhan.

## Cara Menggunakan

### 1. Buka aplikasi

Buka file `index.html` di browser modern atau jalankan melalui server lokal seperti Apache/XAMPP.

### 2. Isi metadata kegiatan

Sebelum unggah foto, isi informasi berikut:

- Nama kegiatan
- Tanggal kegiatan
- Tag kegiatan

Metadata ini akan ikut disimpan ke setiap foto yang diproses pada sesi tersebut.

### 3. Pilih atau seret foto

Unggah foto yang ingin diperiksa. Setelah proses berjalan, ArkTik akan:

- membaca file gambar di browser,
- menganalisis tingkat ketajaman,
- mendeteksi foto yang terlalu blur atau terlalu mirip,
- memisahkan hasil ke daftar lolos sortir atau karantina.

### 4. Periksa hasil

Setiap kartu foto menampilkan ringkasan singkat, thumbnail, status, dan tombol detail.

- Klik **Lihat detail** untuk membuka pop up informasi lengkap.
- Pada foto karantina, gunakan tombol **Kembalikan** jika foto tetap layak dipakai.
- Gunakan ikon sampah untuk menghapus foto dari karantina.

### 5. Ekspor hasil

Gunakan fitur export untuk mengunduh foto lolos sortir dalam bentuk ZIP, dikelompokkan sesuai folder atau kategori yang dipilih.

## Cara Kerja Skor dan Penyortiran Foto

ArkTik melakukan analisis gambar langsung di browser menggunakan Canvas API. Tujuannya bukan membuat penilaian artistik, tetapi memberi sinyal teknis sederhana untuk membantu sortir awal.

### 1. Pembacaan gambar

Setelah file diunggah, aplikasi memuat gambar dengan `createImageBitmap()` jika tersedia. Jika tidak, aplikasi memakai elemen `Image` biasa sebagai fallback.

### 2. Downsampling

Gambar diperkecil lebih dulu ke ukuran maksimal sisi 320 piksel. Langkah ini membuat proses analisis lebih ringan dan lebih cepat di client.

### 3. Konversi ke grayscale

Setelah itu gambar diubah menjadi grayscale agar analisis fokus pada luminance, bukan warna. Rumus luminance yang dipakai adalah:

```text
gray = red * 0.299 + green * 0.587 + blue * 0.114
```

### 4. Menghitung ketajaman dengan Laplacian Variance

Skor blur utama dihitung memakai variasi Laplacian. Metode ini melihat perubahan intensitas antar piksel di sekitar setiap titik.

Rumus inti yang digunakan:

```text
laplacian = center * 4 - left - right - top - bottom
```

Setelah semua respons Laplacian dikumpulkan, aplikasi menghitung variansnya. Nilai varians yang lebih tinggi biasanya menandakan foto lebih tajam, sedangkan nilai rendah biasanya menunjukkan blur, motion blur, atau defocus.

Di kode, fungsi ini ada di `computeLaplacianVariance()`.

### 5. Menghitung kontras

Aplikasi juga menghitung kontras dari grayscale dengan melihat simpangan baku intensitas piksel. Kontras ini membantu memberi gambaran tambahan tentang karakter gambar.

Fungsi yang dipakai adalah `computeContrast()`.

### 6. Deteksi foto mirip atau redundan

Untuk membantu memilah foto yang terlalu mirip, aplikasi membuat perceptual hash sederhana.

Langkahnya:

- ambil sampel 8 x 8 titik dari gambar,
- hitung rata-rata kecerahan sampel,
- ubah tiap sampel menjadi bit 1 atau 0 berdasarkan posisi di atas atau di bawah rata-rata,
- hasilnya menjadi hash 64-bit sederhana.

Hash ini dipakai bersama perbandingan jarak bit untuk mendeteksi foto yang kemungkinan besar duplikat atau terlalu mirip.

Fungsi yang terlibat:

- `buildPerceptualHash()`
- `hashDistance()`
- `isDuplicate()`

### 7. Penentuan status foto

Hasil analisis dipakai untuk menentukan status foto, misalnya:

- blur terlalu rendah kualitasnya,
- foto mirip dengan foto lain,
- foto aman untuk masuk ke lolos sortir.

Foto yang tidak lolos akan masuk karantina agar bisa ditinjau ulang oleh operator.

## Teknologi yang Digunakan

- HTML5 untuk struktur halaman.
- CSS kustom di `config/style.css` untuk layout, branding, dan responsif.
- Tailwind CSS CDN untuk utility class dan styling cepat.
- Vanilla JavaScript untuk seluruh interaksi aplikasi.
- IndexedDB untuk penyimpanan sementara di browser.
- Canvas API untuk membaca dan menganalisis gambar.
- JSZip untuk membuat arsip ZIP hasil export.
- File API dan Blob API untuk menangani unggahan foto.

## Penyimpanan Data

Aplikasi ini tidak menggunakan database server. Semua data disimpan sementara di IndexedDB browser dalam bentuk:

- file foto,
- metadata sesi,
- hasil analisis gambar,
- status foto,
- hasil sortir dan karantina.

Artinya, data akan tetap ada selama browser dan storage lokal belum dibersihkan. Namun aplikasi ini tetap dianggap client-side workspace, bukan sistem arsip permanen.

## Struktur File

```text
ArTik/
├── index.html
├── app.js
├── config/
│   └── style.css
└── assets/
    ├── background.png
    └── timliputan.png
```

## Catatan Teknis

- Aplikasi berjalan tanpa build step.
- Tidak ada framework JavaScript seperti React atau Vue.
- Semua proses analisis dilakukan di browser pengguna.
- Kinerja analisis sengaja dibuat ringan dengan downsampling gambar sebelum perhitungan blur.
- Jika browser tidak mendukung `createImageBitmap`, aplikasi memakai fallback berbasis elemen `Image`.

## Kebutuhan Browser

Disarankan memakai browser modern yang mendukung:

- IndexedDB
- Canvas API
- File API
- Blob API
- download ZIP dari browser

## Pengembangan Lanjutan

Beberapa pengembangan yang mungkin ditambahkan nanti:

- filter status lebih detail,
- detail log aktivitas per sesi,
- ekspor laporan metadata,
- pengaturan ambang blur dan duplikasi,
- preview yang lebih besar untuk pemeriksaan manual.

## Lisensi

Proyek ini digunakan untuk kebutuhan internal tim liputan Diskominfotik Provinsi Lampung.