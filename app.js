const DB_NAME = 'arktik-staging-db';
const DB_VERSION = 1;
const STORE_NAME = 'photos';
const metaDefaults = {
  eventName: '',
  eventDate: '',
  eventTag: '',
};

class DatabaseService {
  constructor() {
    this.db = null;
  }

  async open() {
    if (this.db) return this.db;

    this.db = await new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(STORE_NAME)) {
          const store = database.createObjectStore(STORE_NAME, { keyPath: 'id' });
          store.createIndex('status', 'status', { unique: false });
          store.createIndex('sessionKey', 'sessionKey', { unique: false });
          store.createIndex('createdAt', 'createdAt', { unique: false });
        }
      };

      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });

    return this.db;
  }

  async putPhoto(photoRecord) {
    const database = await this.open();
    return new Promise((resolve, reject) => {
      const tx = database.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(photoRecord);
      tx.oncomplete = () => resolve(photoRecord);
      tx.onerror = () => reject(tx.error);
    });
  }

  async getAllPhotos() {
    const database = await this.open();
    return new Promise((resolve, reject) => {
      const tx = database.transaction(STORE_NAME, 'readonly');
      const request = tx.objectStore(STORE_NAME).getAll();
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error);
    });
  }

  async deletePhoto(id) {
    const database = await this.open();
    return new Promise((resolve, reject) => {
      const tx = database.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async clearAll() {
    const database = await this.open();
    return new Promise((resolve, reject) => {
      const tx = database.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
}

class PhotoAnalyzer {
  constructor() {
    this.scanCanvas = document.createElement('canvas');
    this.scanContext = this.scanCanvas.getContext('2d', { willReadFrequently: true });
  }

  async analyze(file) {
    const sourceImage = await this.loadImageSource(file);
    const targetSize = this.computeTargetSize(sourceImage.width, sourceImage.height);
    this.scanCanvas.width = targetSize.width;
    this.scanCanvas.height = targetSize.height;
    this.scanContext.drawImage(sourceImage, 0, 0, targetSize.width, targetSize.height);

    const imageData = this.scanContext.getImageData(0, 0, targetSize.width, targetSize.height);
    const grayscale = this.toGrayscale(imageData.data, targetSize.width, targetSize.height);
    const laplacianVariance = this.computeLaplacianVariance(grayscale, targetSize.width, targetSize.height);
    const contrast = this.computeContrast(grayscale);
    const fingerprint = this.buildPerceptualHash(grayscale, targetSize.width, targetSize.height);

    return {
      width: sourceImage.width,
      height: sourceImage.height,
      laplacianVariance,
      contrast,
      hash: fingerprint.hash,
      averageBrightness: fingerprint.averageBrightness,
      fileSize: file.size,
    };
  }

  async loadImageSource(file) {
    if (typeof createImageBitmap === 'function') {
      try {
        return await createImageBitmap(file);
      } catch (error) {
        console.warn('createImageBitmap fallback engaged:', error);
      }
    }

    const objectUrl = URL.createObjectURL(file);
    try {
      const image = await new Promise((resolve, reject) => {
        const element = new Image();
        element.onload = () => resolve(element);
        element.onerror = () => reject(new Error('Gagal memuat gambar untuk analisis Canvas.'));
        element.src = objectUrl;
      });
      return image;
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  computeTargetSize(width, height) {
    const maxSide = 320;
    const ratio = Math.min(1, maxSide / Math.max(width, height));
    return {
      width: Math.max(1, Math.round(width * ratio)),
      height: Math.max(1, Math.round(height * ratio)),
    };
  }

  toGrayscale(data, width, height) {
    const output = new Float32Array(width * height);
    for (let index = 0, pixel = 0; index < data.length; index += 4, pixel += 1) {
      const red = data[index];
      const green = data[index + 1];
      const blue = data[index + 2];
      output[pixel] = red * 0.299 + green * 0.587 + blue * 0.114;
    }
    return output;
  }

  computeContrast(grayscale) {
    if (!grayscale.length) return 0;

    const mean = grayscale.reduce((sum, value) => sum + value, 0) / grayscale.length;
    const variance = grayscale.reduce((sum, value) => sum + (value - mean) ** 2, 0) / grayscale.length;
    return Math.sqrt(variance);
  }

  /*
    Laplacian variance is a classical focus metric because it measures how quickly
    intensity changes around each pixel. The Laplacian operator approximates the
    second spatial derivative, so sharp edges produce large positive/negative swings.
    We first downsample the image to keep client-side processing cheap, then convert it
    to grayscale so the derivative is driven by luminance rather than color noise.
    After that, each non-border pixel is compared with its four orthogonal neighbors:
      laplacian = center * 4 - left - right - top - bottom
    The final variance is computed over all Laplacian responses. A higher variance
    usually means more edge energy and, therefore, a sharper photograph. A low score
    suggests blur, motion smear, or defocus, but artistic bokeh can also reduce the score.
  */
  computeLaplacianVariance(grayscale, width, height) {
    if (width < 3 || height < 3) return 0;

    const responses = [];
    for (let y = 1; y < height - 1; y += 1) {
      for (let x = 1; x < width - 1; x += 1) {
        const centerIndex = y * width + x;
        const center = grayscale[centerIndex];
        const laplacian =
          center * 4 -
          grayscale[centerIndex - 1] -
          grayscale[centerIndex + 1] -
          grayscale[centerIndex - width] -
          grayscale[centerIndex + width];
        responses.push(laplacian);
      }
    }

    const mean = responses.reduce((sum, value) => sum + value, 0) / responses.length;
    return responses.reduce((sum, value) => sum + (value - mean) ** 2, 0) / responses.length;
  }

  buildPerceptualHash(grayscale, width, height) {
    const gridSize = 8;
    const samples = [];

    for (let gridY = 0; gridY < gridSize; gridY += 1) {
      for (let gridX = 0; gridX < gridSize; gridX += 1) {
        const x = Math.min(width - 1, Math.max(0, Math.round(((gridX + 0.5) / gridSize) * (width - 1))));
        const y = Math.min(height - 1, Math.max(0, Math.round(((gridY + 0.5) / gridSize) * (height - 1))));
        samples.push(grayscale[y * width + x]);
      }
    }

    const averageBrightness = samples.reduce((sum, value) => sum + value, 0) / samples.length;
    const hash = samples.map((value) => (value >= averageBrightness ? '1' : '0')).join('');

    return { hash, averageBrightness };
  }
}

class ArkTikApp {
  constructor() {
    this.db = new DatabaseService();
    this.analyzer = new PhotoAnalyzer();
    this.state = {
      activeTab: 'ready',
      records: [],
      session: { ...metaDefaults },
      loading: false,
      stagedFiles: [],
      searchQuery: '',
      exportFolderKey: 'all',
      detailRecord: null,
    };

    this.elements = this.cacheElements();
    this.sessionKey = null;
    this.justRestoredId = null;
  }

  cacheElements() {
    return {
      sessionForm: document.getElementById('sessionForm'),
      eventName: document.getElementById('eventName'),
      eventDate: document.getElementById('eventDate'),
      eventTag: document.getElementById('eventTag'),
      searchInput: document.getElementById('searchInput'),
      clearSearchButton: document.getElementById('clearSearchButton'),
      stagedInfo: document.getElementById('stagedInfo'),
      dropzone: document.getElementById('dropzone'),
      fileInput: document.getElementById('fileInput'),
      readyTab: document.getElementById('readyTab'),
      quarantineTab: document.getElementById('quarantineTab'),
      tabDescription: document.getElementById('tabDescription'),
      photoGrid: document.getElementById('photoGrid'),
      readyCount: document.getElementById('readyCount'),
      quarantineCount: document.getElementById('quarantineCount'),
      processedCount: document.getElementById('processedCount'),
      reductionCount: document.getElementById('reductionCount'),
      exportZipButton: document.getElementById('exportZipButton'),
      exportFolderSelect: document.getElementById('exportFolderSelect'),
      exportFolderSummary: document.getElementById('exportFolderSummary'),
      clearQuarantineButton: document.getElementById('clearQuarantineButton'),
      purgeButton: document.getElementById('purgeButton'),
      detailModal: document.getElementById('detailModal'),
      detailModalBackdrop: document.getElementById('detailModalBackdrop'),
      detailModalClose: document.getElementById('detailModalClose'),
      detailModalCloseAlt: document.getElementById('detailModalCloseAlt'),
      detailModalImage: document.getElementById('detailModalImage'),
      detailModalTitle: document.getElementById('detailModalTitle'),
      detailModalBadges: document.getElementById('detailModalBadges'),
      detailModalReason: document.getElementById('detailModalReason'),
      detailModalDimensions: document.getElementById('detailModalDimensions'),
      detailModalSession: document.getElementById('detailModalSession'),
      detailModalEventName: document.getElementById('detailModalEventName'),
      detailModalEventTag: document.getElementById('detailModalEventTag'),
      detailModalFileName: document.getElementById('detailModalFileName'),
      detailModalScore: document.getElementById('detailModalScore'),
      detailModalRestore: document.getElementById('detailModalRestore'),
      detailModalDelete: document.getElementById('detailModalDelete'),
      toastHost: document.getElementById('toastHost'),
    };
  }

  async init() {
    await this.db.open();
    this.bindEvents();
    await this.loadExistingSession();
    this.render();
    window.addEventListener('beforeunload', () => this.dispose(), { once: true });
  }

  bindEvents() {
    this.elements.sessionForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      await this.processStagedFiles();
    });
    this.elements.eventName.addEventListener('input', () => this.captureSessionMeta());
    this.elements.eventDate.addEventListener('input', () => this.captureSessionMeta());
    this.elements.eventTag.addEventListener('change', () => this.captureSessionMeta());

    this.elements.fileInput.addEventListener('change', (event) => this.stageFiles(event.target.files));
    this.elements.searchInput.addEventListener('input', (event) => this.setSearchQuery(event.target.value));
    this.elements.clearSearchButton.addEventListener('click', () => this.setSearchQuery(''));
    this.elements.exportFolderSelect.addEventListener('change', (event) => this.setExportFolderKey(event.target.value));

    this.elements.dropzone.addEventListener('dragover', (event) => {
      event.preventDefault();
      this.elements.dropzone.classList.add('border-blue-400', 'bg-blue-500/10');
    });

    this.elements.dropzone.addEventListener('dragleave', () => {
      this.elements.dropzone.classList.remove('border-blue-400', 'bg-blue-500/10');
    });

    this.elements.dropzone.addEventListener('drop', async (event) => {
      event.preventDefault();
      this.elements.dropzone.classList.remove('border-blue-400', 'bg-blue-500/10');
      this.stageFiles(event.dataTransfer.files);
    });

    this.elements.readyTab.addEventListener('click', () => this.switchTab('ready'));
    this.elements.quarantineTab.addEventListener('click', () => this.switchTab('quarantine'));
    this.elements.exportZipButton.addEventListener('click', () => this.exportZip());
    this.elements.clearQuarantineButton.addEventListener('click', () => this.clearQuarantine());
    this.elements.purgeButton.addEventListener('click', () => this.purgeSession());
    this.elements.detailModalBackdrop.addEventListener('click', () => this.closeDetailModal());
    this.elements.detailModalClose.addEventListener('click', () => this.closeDetailModal());
    this.elements.detailModalCloseAlt.addEventListener('click', () => this.closeDetailModal());
    this.elements.detailModalRestore.addEventListener('click', () => {
      if (this.state.detailRecord && this.state.detailRecord.status === 'quarantine') {
        this.restorePhoto(this.state.detailRecord.id);
        this.closeDetailModal();
      }
    });
    this.elements.detailModalDelete.addEventListener('click', () => {
      if (this.state.detailRecord && this.state.detailRecord.status === 'quarantine') {
        this.deleteQuarantinePhoto(this.state.detailRecord.id);
        this.closeDetailModal();
      }
    });

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        this.closeDetailModal();
      }
    });
  }

  captureSessionMeta() {
    this.state.session = {
      eventName: this.elements.eventName.value.trim(),
      eventDate: this.elements.eventDate.value,
      eventTag: this.elements.eventTag.value,
    };
    this.sessionKey = [this.state.session.eventName, this.state.session.eventDate, this.state.session.eventTag].join('|');
  }

  async loadExistingSession() {
    const records = await this.db.getAllPhotos();
    this.state.records = records
      .map((record) => ({
        ...record,
        previewUrl: record.blob ? URL.createObjectURL(record.blob) : record.previewUrl,
      }))
      .sort((first, second) => new Date(second.createdAt) - new Date(first.createdAt));
    if (records.length > 0) {
      const sample = records[0];
      this.state.session = sample.sessionMeta || { ...metaDefaults };
      this.sessionKey = sample.sessionKey || null;
      this.elements.eventName.value = this.state.session.eventName || '';
      this.elements.eventDate.value = this.state.session.eventDate || '';
      this.elements.eventTag.value = this.state.session.eventTag || '';
    }

    this.syncExportFolderSelection();
  }

  stageFiles(fileList) {
    const files = Array.from(fileList || []).filter((file) => file.type.startsWith('image/'));
    if (!files.length) {
      this.toast('Pilih minimal satu foto.', 'amber');
      return;
    }

    this.state.stagedFiles = files;
    this.elements.fileInput.value = '';
    this.render();
    this.toast(`${files.length} foto siap diperiksa. Klik Mulai Penyortiran untuk melanjutkan.`, 'blue');
  }

  async processStagedFiles() {
    if (!this.state.stagedFiles.length) {
      this.toast('Belum ada foto yang dipilih. Seret foto lalu klik Mulai Penyortiran.', 'amber');
      return;
    }

    await this.handleFiles(this.state.stagedFiles);
    this.state.stagedFiles = [];
    this.render();
  }

  async handleFiles(fileList) {
    const files = Array.from(fileList || []).filter((file) => file.type.startsWith('image/'));
    if (!files.length) {
      this.toast('Pilih minimal satu foto.', 'amber');
      return;
    }

    this.captureSessionMeta();
    if (!this.state.session.eventName || !this.state.session.eventDate || !this.state.session.eventTag) {
      this.toast('Lengkapi nama kegiatan, tanggal, dan tag terlebih dahulu.', 'red');
      return;
    }

    this.setLoading(true);
    const sessionScopedRecords = this.state.records.filter((record) => record.sessionKey === this.sessionKey);
    const existingReadyRecords = sessionScopedRecords.filter((record) => record.status === 'ready');
    const existingQuarantineRecords = sessionScopedRecords.filter((record) => record.status === 'quarantine');
    const existingRecords = [...existingReadyRecords, ...existingQuarantineRecords];
    const newRecords = [];

    for (const file of files) {
      const analysis = await this.analyzer.analyze(file);
      const duplicateMatch = existingRecords.find((record) => this.isDuplicate(record, analysis));
      const blurThreshold = 1400;
      const contrastThreshold = 45;
      let status = 'ready';
      let reason = `Siap arsip: fokus ${analysis.laplacianVariance.toFixed(1)} | kontras ${analysis.contrast.toFixed(1)}`;

      if (analysis.laplacianVariance < blurThreshold || analysis.contrast < contrastThreshold) {
        status = 'quarantine';
        reason = `Perlu dicek: fokus ${analysis.laplacianVariance.toFixed(1)} | kontras ${analysis.contrast.toFixed(1)}`;
      }

      if (duplicateMatch) {
        status = 'quarantine';
        reason = 'Perlu dicek: foto mirip dengan unggahan lain.';
      }

      const previewUrl = URL.createObjectURL(file);
      const record = {
        id: crypto.randomUUID(),
        name: file.name,
        type: file.type,
        size: file.size,
        createdAt: new Date().toISOString(),
        status,
        reason,
        restored: false,
        sessionKey: this.sessionKey,
        sessionMeta: { ...this.state.session },
        analysis,
        blob: file,
        previewUrl,
      };

      newRecords.push(record);
      existingRecords.push(record);
      await this.db.putPhoto(record);
    }

    this.state.records = [...newRecords, ...this.state.records].sort(
      (first, second) => new Date(second.createdAt) - new Date(first.createdAt),
    );

    this.setLoading(false);
    this.render();
    this.toast(`${newRecords.length} foto sudah diperiksa.`, 'blue');
    this.elements.fileInput.value = '';
  }

  isDuplicate(record, analysis) {
    const sameDimension = record.analysis.width === analysis.width && record.analysis.height === analysis.height;
    const hashDistance = this.hashDistance(record.analysis.hash, analysis.hash);
    const brightnessDistance = Math.abs((record.analysis.averageBrightness || 0) - (analysis.averageBrightness || 0));
    const fileSizeDistance = Math.abs((record.size || 0) - (analysis.fileSize || 0));
    const sizeRatio = fileSizeDistance / Math.max(record.size || 1, analysis.fileSize || 1);
    return sameDimension && hashDistance <= 3 && brightnessDistance <= 6 && sizeRatio <= 0.025;
  }

  hashDistance(firstHash, secondHash) {
    if (!firstHash || !secondHash || firstHash.length !== secondHash.length) return Number.MAX_SAFE_INTEGER;

    let distance = 0;
    for (let index = 0; index < firstHash.length; index += 1) {
      if (firstHash[index] !== secondHash[index]) distance += 1;
    }

    return distance;
  }

  switchTab(tab) {
    this.state.activeTab = tab;
    this.render();
  }

  setLoading(isLoading) {
    this.state.loading = isLoading;
    this.render();
  }

  getVisibleRecords() {
    const query = this.state.searchQuery.trim().toLowerCase();
    return this.state.records.filter((record) => {
      if (record.status !== this.state.activeTab) return false;
      if (!query) return true;

      const folderLabel = this.getSessionFolderLabel(record.sessionMeta);
      const haystack = [
        record.name,
        record.reason,
        record.sessionMeta?.eventName,
        record.sessionMeta?.eventDate,
        record.sessionMeta?.eventTag,
        folderLabel,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();

      return haystack.includes(query);
    });
  }

  render() {
    this.renderTabs();
    this.renderStats();
    this.renderSessionState();
    this.renderExportFolders();
    this.renderGrid();
  }

  renderTabs() {
    const isReady = this.state.activeTab === 'ready';
    this.elements.readyTab.classList.toggle('active', isReady);
    this.elements.readyTab.classList.toggle('text-slate-400', !isReady);
    this.elements.readyTab.classList.toggle('text-white', isReady);
    this.elements.quarantineTab.classList.toggle('active', !isReady);
    this.elements.quarantineTab.classList.toggle('text-slate-400', isReady);
    this.elements.quarantineTab.classList.toggle('text-white', !isReady);

    this.elements.tabDescription.innerHTML = isReady
      ? '<span class="font-semibold text-emerald-400">Lolos Sortir:</span> foto yang tajam dan siap dipakai.'
      : '<span class="font-semibold text-amber-400">Karantina:</span> foto yang buram atau mirip. Cek lagi sebelum dipakai.';
  }

  renderSessionState() {
    const stagedCount = this.state.stagedFiles.length;
    const queryLabel = this.state.searchQuery.trim()
      ? `Pencarian aktif: ${this.state.searchQuery.trim()}`
      : 'Belum ada pencarian aktif.';

    if (this.elements.stagedInfo) {
      this.elements.stagedInfo.textContent = stagedCount
        ? `${stagedCount} foto sudah dipilih dan menunggu pemeriksaan.`
        : 'Belum ada foto dipilih. Seret file lalu klik Mulai Penyortiran.';
    }

    if (this.elements.clearSearchButton) {
      this.elements.clearSearchButton.disabled = !this.state.searchQuery.trim();
    }

    if (this.elements.searchInput) {
      this.elements.searchInput.setAttribute('aria-label', queryLabel);
    }
  }

  renderExportFolders() {
    if (!this.elements.exportFolderSelect) return;

    const groups = this.getExportFolderGroups();
    const selectedKey = groups.some((group) => group.key === this.state.exportFolderKey) ? this.state.exportFolderKey : 'all';
    this.state.exportFolderKey = selectedKey;

    this.elements.exportFolderSelect.innerHTML = [
      '<option value="all">Semua folder siap ekspor</option>',
      ...groups.map((group) => `<option value="${this.escapeHtml(group.key)}">${this.escapeHtml(group.label)} (${group.count})</option>`),
    ].join('');
    this.elements.exportFolderSelect.value = selectedKey;

    if (this.elements.exportFolderSummary) {
      this.elements.exportFolderSummary.textContent =
        selectedKey === 'all'
          ? 'Paket akan dipisah ke folder masing-masing kegiatan atau tag.'
          : `Paket hanya akan berisi: ${groups.find((group) => group.key === selectedKey)?.label || 'kelompok terpilih'}`;
    }
  }

  renderStats() {
    const readyCount = this.state.records.filter((record) => record.status === 'ready').length;
    const quarantineCount = this.state.records.filter((record) => record.status === 'quarantine').length;
    const processedCount = this.state.records.length;
    const reductionCount = quarantineCount;

    this.elements.readyCount.textContent = readyCount;
    this.elements.quarantineCount.textContent = quarantineCount;
    this.elements.processedCount.textContent = processedCount;
    this.elements.reductionCount.textContent = reductionCount;
  }

  renderGrid() {
    const records = this.getVisibleRecords();
    if (this.state.loading) {
      this.elements.photoGrid.innerHTML = Array.from({ length: 6 })
        .map(
          () => `
          <article class="photo-card skeleton rounded-3xl border border-slate-800 bg-slate-950/70 p-4">
            <div class="aspect-[4/5] rounded-2xl bg-slate-800/80"></div>
            <div class="mt-4 space-y-3">
              <div class="h-4 w-2/3 rounded bg-slate-800/80"></div>
              <div class="h-3 w-full rounded bg-slate-800/70"></div>
              <div class="h-3 w-5/6 rounded bg-slate-800/70"></div>
            </div>
          </article>`,
        )
        .join('');
      return;
    }

    if (!records.length) {
      this.elements.photoGrid.innerHTML = `
        <div class="col-span-full rounded-3xl border border-dashed border-slate-800 bg-slate-950/50 p-10 text-center text-sm text-slate-400">
          ${this.state.searchQuery.trim() ? 'Tidak ada hasil yang cocok untuk pencarian ini.' : 'Belum ada foto pada tab ini. Unggah foto untuk memulai proses sortir.'}
        </div>
      `;
      return;
    }

    this.elements.photoGrid.innerHTML = records.map((record) => this.buildCard(record)).join('');
    this.elements.photoGrid.querySelectorAll('[data-action="view-detail"]').forEach((button) => {
      button.addEventListener('click', (event) => {
        const id = event.currentTarget.getAttribute('data-id');
        this.openDetailModal(id);
      });
    });
    this.elements.photoGrid.querySelectorAll('[data-action="restore"]').forEach((button) => {
      button.addEventListener('click', async (event) => {
        const id = event.currentTarget.getAttribute('data-id');
        await this.restorePhoto(id);
      });
    });
    this.elements.photoGrid.querySelectorAll('[data-action="delete-quarantine"]').forEach((button) => {
      button.addEventListener('click', async (event) => {
        const id = event.currentTarget.getAttribute('data-id');
        await this.deleteQuarantinePhoto(id);
      });
    });
  }

  buildCard(record) {
    const cardClasses = ['photo-card', 'rounded-3xl', 'border', 'border-slate-800', 'bg-slate-950/80', 'p-4', 'shadow-soft'];
    if (this.justRestoredId === record.id) {
      cardClasses.push('restore-pop');
    }
    const statusStyles =
      record.status === 'ready'
        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
        : 'border-amber-500/30 bg-amber-500/10 text-amber-200';

    const badgeLabel = record.status === 'ready' ? 'Lolos Sortir' : 'Karantina';
    const imageUrl = record.previewUrl;
    const folderLabel = this.getSessionFolderLabel(record.sessionMeta);
    const actionButton =
      record.status === 'quarantine'
        ? `
          <div class="mt-4 grid grid-cols-[minmax(0,1fr)_3rem] gap-2 sm:grid-cols-[minmax(0,1fr)_3rem]">
            <button data-action="restore" data-id="${record.id}" type="button" class="w-full rounded-2xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2.5 text-sm font-semibold text-emerald-200 transition hover:bg-emerald-500/20">Kembalikan</button>
            <button data-action="delete-quarantine" data-id="${record.id}" type="button" class="flex h-full min-h-[2.75rem] items-center justify-center rounded-2xl border border-red-500/40 bg-red-500/10 text-red-200 transition hover:bg-red-500/20" aria-label="Hapus">
              <svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                <path stroke-linecap="round" stroke-linejoin="round" d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2m-8 0h8m-9 0v12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2V6M10 11v6m4-6v6" />
              </svg>
            </button>
          </div>`
        : '';

    const detailButton = `
      <button data-action="view-detail" data-id="${record.id}" type="button" class="w-full rounded-2xl border border-slate-700 bg-slate-900 px-3 py-2.5 text-sm font-semibold text-slate-200 transition hover:border-slate-500 hover:bg-slate-800">
        Lihat detail
      </button>`;

    return `
      <article class="${cardClasses.join(' ')}">
        <div class="relative overflow-hidden rounded-2xl border border-slate-800 bg-slate-900">
          <button data-action="view-detail" data-id="${record.id}" type="button" class="group block w-full text-left">
            <img src="${imageUrl}" alt="${this.escapeHtml(record.name)}" class="photo-thumb h-full w-full transition duration-200 group-hover:scale-[1.02]" />
          </button>
          <div class="absolute left-3 top-3 rounded-full border px-3 py-1 text-xs font-semibold ${statusStyles}">
            ${badgeLabel}
          </div>
        </div>
        <div class="mt-4 space-y-2">
          <h3 class="line-clamp-1 text-sm font-semibold text-white">${this.escapeHtml(record.name)}</h3>
          <div class="flex flex-wrap gap-2 text-[11px] text-slate-300">
            <span class="rounded-full border border-slate-700 bg-slate-900 px-2.5 py-1">Kelompok: ${this.escapeHtml(folderLabel)}</span>
          </div>
          <p class="line-clamp-2 text-xs leading-5 text-slate-400">${this.escapeHtml(this.getCardSummary(record))}</p>
          ${detailButton}
          ${actionButton}
        </div>
      </article>
    `;
  }

  getCardSummary(record) {
    if (record.status === 'quarantine') {
      return record.reason;
    }

    return 'Foto ini sudah lolos sortir dan siap dipakai.';
  }

  async restorePhoto(id) {
    const record = this.state.records.find((item) => item.id === id);
    if (!record) return;

    record.status = 'ready';
    record.reason = 'Dipindahkan kembali ke Lolos Sortir oleh admin.';
    record.restored = true;
    this.justRestoredId = id;
    await this.db.putPhoto(record);
    this.render();
    this.toast('Foto kembali masuk Lolos Sortir.', 'emerald');
    setTimeout(() => {
      if (this.justRestoredId === id) {
        this.justRestoredId = null;
        this.render();
      }
    }, 320);
  }

  async deleteQuarantinePhoto(id) {
    const record = this.state.records.find((item) => item.id === id);
    if (!record || record.status !== 'quarantine') return;

    const confirmation = window.confirm('Hapus foto ini dari karantina? Foto akan hilang dari ruang kerja.');
    if (!confirmation) return;

    this.revokeRecordPreviewUrl(record);
    await this.db.deletePhoto(id);
    this.state.records = this.state.records.filter((item) => item.id !== id);
    this.render();
    this.toast('Foto di karantina sudah dihapus.', 'red');
  }

  openDetailModal(id) {
    const record = this.state.records.find((item) => item.id === id);
    if (!record) return;

    this.state.detailRecord = record;
    this.elements.detailModalTitle.textContent = record.name;
    this.elements.detailModalImage.src = record.previewUrl;
    this.elements.detailModalImage.alt = record.name;
    this.elements.detailModalBadges.innerHTML = `
      <span class="rounded-full border ${record.status === 'ready' ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200' : 'border-amber-500/30 bg-amber-500/10 text-amber-200'} px-3 py-1 text-xs font-semibold">
        ${record.status === 'ready' ? 'Lolos Sortir' : 'Karantina'}
      </span>
      <span class="rounded-full border border-slate-700 bg-slate-900 px-3 py-1 text-xs text-slate-300">
        Kelompok: ${this.escapeHtml(this.getSessionFolderLabel(record.sessionMeta))}
      </span>
    `;
    this.elements.detailModalReason.textContent = record.reason;
    this.elements.detailModalDimensions.textContent = `${record.analysis.width} x ${record.analysis.height} px`;
    this.elements.detailModalSession.textContent = `${record.sessionMeta?.eventName || '-'} / ${record.sessionMeta?.eventDate || '-'} / ${record.sessionMeta?.eventTag || '-'}`;
    this.elements.detailModalEventName.textContent = record.sessionMeta?.eventName || '-';
    this.elements.detailModalEventTag.textContent = record.sessionMeta?.eventTag || '-';
    this.elements.detailModalFileName.textContent = record.name;
    this.elements.detailModalScore.textContent = `${record.analysis.laplacianVariance.toFixed(1)}`;

    const canRestore = record.status === 'quarantine';
    this.elements.detailModalRestore.classList.toggle('hidden', !canRestore);
    this.elements.detailModalDelete.classList.toggle('hidden', !canRestore);

    this.elements.detailModal.classList.add('is-open');
    this.elements.detailModal.classList.remove('hidden');
    document.body.classList.add('overflow-hidden');
  }

  closeDetailModal() {
    this.state.detailRecord = null;
    this.elements.detailModal.classList.remove('is-open');
    this.elements.detailModal.classList.add('hidden');
    document.body.classList.remove('overflow-hidden');
  }

  async exportZip() {
    if (typeof JSZip === 'undefined') {
      this.toast('Fitur unduhan belum siap. Coba muat ulang halaman.', 'red');
      return;
    }

    const readyRecords = this.getExportReadyRecords();
    if (!readyRecords.length) {
      this.toast('Belum ada foto yang siap diunduh.', 'amber');
      return;
    }

    const zip = new JSZip();
    const folder = zip.folder('ready-to-archive');
    const folderGroups = this.groupRecordsByFolder(readyRecords);
    const manifest = {
      aplikasi: 'ArkTik',
      namaKegiatan: this.state.session.eventName,
      tanggalKegiatan: this.state.session.eventDate,
      kategoriTag: this.state.session.eventTag,
      jumlahFotoLolos: readyRecords.length,
      jumlahSampahTereduksi: this.state.records.filter((record) => record.status === 'quarantine').length,
      jumlahKarantina: this.state.records.filter((record) => record.status === 'quarantine').length,
      folderEkspor: this.state.exportFolderKey,
      folderTersedia: folderGroups.map((group) => group.label),
      dieksporPada: new Date().toISOString(),
      format: 'zip-manifest-json',
    };

    for (const group of folderGroups) {
      const subfolder = folder.folder(this.getFolderArchiveName(group.label));
      for (const record of group.records) {
        subfolder.file(record.name, record.blob);
      }
    }

    zip.file('manifest.json', JSON.stringify(manifest, null, 2));
    const blob = await zip.generateAsync({ type: 'blob' });

    const objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = `arktik-${this.slugify(this.state.session.eventName || 'arsip')}-${this.state.session.eventDate || 'session'}.zip`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    this.toast('Paket arsip siap diunduh.', 'blue');
  }

  async purgeSession() {
    const confirmation = window.confirm('Tindakan ini akan menghapus semua foto yang tersimpan di ruang kerja. Lanjutkan?');
    if (!confirmation) return;

    this.revokePreviewUrls();
    await this.db.clearAll();
    this.state.records = [];
    this.state.session = { ...metaDefaults };
    this.sessionKey = null;
    this.elements.eventName.value = '';
    this.elements.eventDate.value = '';
    this.elements.eventTag.value = '';
    this.closeDetailModal();
    this.render();
    this.toast('Ruang kerja sudah dikosongkan.', 'red');
  }

  async clearQuarantine() {
    const quarantineRecords = this.state.records.filter((record) => record.status === 'quarantine');
    if (!quarantineRecords.length) {
      this.toast('Tidak ada foto di karantina untuk dihapus.', 'amber');
      return;
    }

    const confirmation = window.confirm('Hapus semua foto di karantina? Foto yang dihapus tidak bisa dipulihkan.');
    if (!confirmation) return;
    this.elements.detailModalBackdrop.addEventListener('click', () => this.closeDetailModal());
    this.elements.detailModalClose.addEventListener('click', () => this.closeDetailModal());
    this.elements.detailModalCloseAlt.addEventListener('click', () => this.closeDetailModal());
    this.elements.detailModalRestore.addEventListener('click', () => {
      if (this.state.detailRecord && this.state.detailRecord.status === 'quarantine') {
        const detailId = this.state.detailRecord.id;
        this.closeDetailModal();
        this.restorePhoto(detailId);
      }
    });
    this.elements.detailModalDelete.addEventListener('click', () => {
      if (this.state.detailRecord && this.state.detailRecord.status === 'quarantine') {
        const detailId = this.state.detailRecord.id;
        this.closeDetailModal();
        this.deleteQuarantinePhoto(detailId);
      }
    });

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        this.closeDetailModal();
      }
    });

    quarantineRecords.forEach((record) => this.revokeRecordPreviewUrl(record));
    await Promise.all(quarantineRecords.map((record) => this.db.deletePhoto(record.id)));
    this.state.records = this.state.records.filter((record) => record.status !== 'quarantine');
    this.closeDetailModal();
    this.render();
    this.toast('Seluruh karantina sudah dikosongkan.', 'red');
  }

  toast(message, tone = 'blue') {
    const palette = {
      blue: 'border-blue-400/30 bg-blue-500/10 text-blue-100',
      emerald: 'border-emerald-400/30 bg-emerald-500/10 text-emerald-100',
      amber: 'border-amber-400/30 bg-amber-500/10 text-amber-100',
      red: 'border-red-400/30 bg-red-500/10 text-red-100',
    };

    const toast = document.createElement('div');
    toast.className = `pointer-events-auto rounded-2xl border px-4 py-3 text-sm shadow-soft backdrop-blur-xl ${palette[tone] || palette.blue}`;
    toast.textContent = message;
    this.elements.toastHost.appendChild(toast);
    setTimeout(() => {
      toast.classList.add('opacity-0', 'translate-y-2');
      toast.style.transition = 'all 220ms ease';
      setTimeout(() => toast.remove(), 220);
    }, 2600);
  }

  slugify(text) {
    return text
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'arsip';
  }

  setSearchQuery(query) {
    this.state.searchQuery = query;
    this.render();
  }

  setExportFolderKey(key) {
    this.state.exportFolderKey = key || 'all';
    this.render();
  }

  syncExportFolderSelection() {
    const groups = this.getExportFolderGroups();
    if (!groups.length) {
      this.state.exportFolderKey = 'all';
      return;
    }

    if (!groups.some((group) => group.key === this.state.exportFolderKey)) {
      this.state.exportFolderKey = 'all';
    }
  }

  getExportReadyRecords() {
    const readyRecords = this.state.records.filter((record) => record.status === 'ready');
    if (this.state.exportFolderKey === 'all') return readyRecords;
    return readyRecords.filter((record) => (record.sessionKey || this.getSessionKey(record.sessionMeta)) === this.state.exportFolderKey);
  }

  getExportFolderGroups() {
    const readyRecords = this.state.records.filter((record) => record.status === 'ready');
    const groups = new Map();

    for (const record of readyRecords) {
      const key = record.sessionKey || this.getSessionKey(record.sessionMeta);
      const label = this.getSessionFolderLabel(record.sessionMeta);
      if (!groups.has(key)) {
        groups.set(key, { key, label, count: 0, records: [] });
      }

      const group = groups.get(key);
      group.count += 1;
      group.records.push(record);
    }

    return [...groups.values()].sort((first, second) => first.label.localeCompare(second.label));
  }

  groupRecordsByFolder(records) {
    const groups = new Map();

    for (const record of records) {
      const key = record.sessionKey || this.getSessionKey(record.sessionMeta);
      const label = this.getSessionFolderLabel(record.sessionMeta);
      if (!groups.has(key)) {
        groups.set(key, { key, label, records: [] });
      }
      groups.get(key).records.push(record);
    }

    return [...groups.values()].sort((first, second) => first.label.localeCompare(second.label));
  }

  getSessionKey(sessionMeta = {}) {
    return [sessionMeta.eventName, sessionMeta.eventDate, sessionMeta.eventTag].join('|');
  }

  getSessionFolderLabel(sessionMeta = {}) {
    const parts = [sessionMeta.eventName, sessionMeta.eventTag, sessionMeta.eventDate].filter(Boolean);
    return parts.length ? parts.join(' / ') : 'Sesi belum diberi nama';
  }

  getFolderArchiveName(folderLabel) {
    return folderLabel
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'folder';
  }

  escapeHtml(value) {
    return String(value)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  revokePreviewUrls() {
    for (const record of this.state.records) {
      if (record.previewUrl && typeof record.previewUrl === 'string' && record.previewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(record.previewUrl);
      }
    }
  }

  revokeRecordPreviewUrl(record) {
    if (record.previewUrl && typeof record.previewUrl === 'string' && record.previewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(record.previewUrl);
    }
  }

  dispose() {
    this.revokePreviewUrls();
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const app = new ArkTikApp();
  app.init().catch((error) => {
    console.error(error);
    alert('ArkTik belum bisa dibuka. Gunakan browser yang lebih baru lalu muat ulang halaman.');
  });
});
