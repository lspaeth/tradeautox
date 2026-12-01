/* TradeAutoX — driver's-license scan check on the dealer signup form.
 *
 * The applicant points their phone camera at the PDF417 barcode on the
 * BACK of their driver's license (or picks a photo of it). ZXing decodes
 * the barcode entirely in the browser: the license image is never
 * uploaded or stored. Only the barcode's text payload (base64-wrapped so
 * form submission can't mangle its control characters) is placed in the
 * form's hidden #dl-payload field and sent with the application, where the
 * server parses it (lib/aamva.js) and pre-computes the approval checks
 * (name match, expiration) Louis sees next to the wholesale-license photo.
 * Scanning is optional — a dealer without a camera simply applies unscanned.
 */
(function (global) {
  'use strict';

  if (typeof document === 'undefined') return;

  function init() {
    var scanBtn = document.getElementById('dl-scan-btn');
    var overlay = document.getElementById('dl-scan-overlay');
    var payloadInput = document.getElementById('dl-payload');
    if (!scanBtn || !overlay || !payloadInput) return;

    var video = document.getElementById('dl-scan-video');
    var status = document.getElementById('dl-scan-status');
    var pageStatus = document.getElementById('dl-status');
    var fileInput = document.getElementById('dl-scan-file');
    var photoLabel = document.getElementById('dl-scan-photo-label');
    var closeBtn = document.getElementById('dl-scan-close');
    var cancelBtn = document.getElementById('dl-scan-cancel');
    var skipBox = document.getElementById('dl-skip');

    var reader = null;     // live PDF417 reader
    var controls = null;   // live scanner controls
    var generation = 0;    // invalidates stale async work after close
    var busy = false;
    var nativeTimer = null; // native BarcodeDetector loop timer

    function setStatus(msg) { status.textContent = msg; }

    function setBusy(on) {
      busy = on;
      if (fileInput) fileInput.disabled = on;
    }

    function makeReader() {
      if (!global.ZXingBrowser) return null;
      var ZX = global.ZXingBrowser;
      // License barcodes are PDF417 (AAMVA). TRY_HARDER + fast attempts make
      // live phone-camera decoding reliable; the defaults miss most frames.
      // The @zxing/browser 0.1.5 UMD doesn't export DecodeHintType, so fall
      // back to numeric hint keys (verified against the bundle:
      // POSSIBLE_FORMATS=2, TRY_HARDER=3, PDF_417=10). BrowserPDF417Reader
      // takes (timeBetweenScansMillis, hints); BrowserMultiFormatReader
      // takes (hints, ...) and forwards its args oddly in 0.1.5, so set the
      // scan interval explicitly after constructing it.
      var hints = null;
      try {
        var DHT = ZX.DecodeHintType || {};
        var BF = ZX.BarcodeFormat || {};
        hints = new Map();
        hints.set(DHT.POSSIBLE_FORMATS != null ? DHT.POSSIBLE_FORMATS : 2,
          [BF.PDF_417 != null ? BF.PDF_417 : 10]);
        hints.set(DHT.TRY_HARDER != null ? DHT.TRY_HARDER : 3, true);
      } catch (e) { hints = null; }
      if (ZX.BrowserPDF417Reader) {
        return new ZX.BrowserPDF417Reader(100, hints);
      }
      // Fallback: multi-format reader also decodes PDF417.
      if (ZX.BrowserMultiFormatReader) {
        var rdr = new ZX.BrowserMultiFormatReader(hints);
        rdr.timeBetweenScansMillis = 100;
        return rdr;
      }
      return null;
    }

    // The raw barcode text rides to the server base64-encoded: HTML form
    // submission normalizes CR/LF inside plain text field values, which
    // would corrupt the AAMVA payload's byte offsets. Base64 is immune.
    function encodePayload(text) {
      var bin = '';
      for (var i = 0; i < text.length; i++) bin += String.fromCharCode(text.charCodeAt(i) & 0xff);
      return btoa(bin);
    }

    function acceptPayload(text) {
      payloadInput.value = encodePayload(String(text || ''));
      closeScanner();
      if (pageStatus) {
        pageStatus.textContent = '\u2713 License scanned \u2014 the details on the card will be checked against your application at approval.';
        pageStatus.className = 'alert ok small';
      }
      if (skipBox) skipBox.checked = false;
    }

    function failToPage(msg) {
      closeScanner();
      if (pageStatus) {
        pageStatus.textContent = msg;
        pageStatus.className = 'alert error small';
      }
    }

    function stopCamera() {
      if (nativeTimer) { clearInterval(nativeTimer); nativeTimer = null; }
      if (controls) {
        try { controls.stop(); } catch (e) { /* already stopped */ }
        controls = null;
      }
      if (video.srcObject) {
        try {
          video.srcObject.getTracks().forEach(function (t) { t.stop(); });
        } catch (e) { /* ignore */ }
        video.srcObject = null;
      }
    }

    function closeScanner() {
      generation++;
      stopCamera();
      setBusy(false);
      overlay.hidden = true;
      document.body.style.overflow = '';
    }

    function cameraUnavailable() {
      video.style.display = 'none';
      setStatus('Camera isn\u2019t available here (no camera, permission denied, or the scanner library didn\u2019t load). ' +
        'You can still use a photo of the BACK of your license below \u2014 or skip the scan and we\u2019ll verify at approval.');
    }

    // Prefer the main rear camera: on many Androids the default
    // "environment" pick is the ultra-wide lens, which can't focus close
    // enough to read a dense PDF417. Probe once to unlock device labels,
    // pick a back camera that isn't ultra-wide/telephoto, and fall back
    // to plain constraints if anything goes wrong.
    async function pickMainCamera(constraints) {
      try {
        var probe = await navigator.mediaDevices.getUserMedia(constraints);
        probe.getTracks().forEach(function (t) { t.stop(); });
        var devices = await navigator.mediaDevices.enumerateDevices();
        var cams = devices.filter(function (d) { return d.kind === 'videoinput'; });
        var back = cams.filter(function (d) { return /back|rear|environment/i.test(d.label || ''); });
        var pool = back.length ? back : cams;
        var main = pool.filter(function (d) { return !/ultra|wide|tele|macro/i.test(d.label || ''); });
        var pick = (main.length ? main : pool)[0];
        if (pick && pick.deviceId) constraints.video.deviceId = { exact: pick.deviceId };
      } catch (e) { /* keep plain constraints */ }
      return constraints;
    }

    async function openStream(constraints) {
      try {
        return await navigator.mediaDevices.getUserMedia(constraints);
      } catch (e) {
        if (!constraints.video.deviceId) throw e;
        delete constraints.video.deviceId;
        return navigator.mediaDevices.getUserMedia(constraints);
      }
    }

    async function startCamera() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        cameraUnavailable();
        return;
      }
      setStatus('Starting camera\u2026');
      try {
        var onDecode = function (result) {
          if (result && !busy) {
            var text = result.getText();
            if (text && text.indexOf('ANSI ') >= 0) acceptPayload(text);
          }
        };
        var constraints = { audio: false, video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 }, advanced: [{ focusMode: 'continuous' }] } };
        await pickMainCamera(constraints);

        // Native BarcodeDetector first (Chrome on Android): the phone's
        // own barcode engine reads PDF417 far more reliably than the
        // ZXing web library. ZXing stays as the fallback (iPhone Safari
        // has no BarcodeDetector).
        var started = false;
        if (global.BarcodeDetector && global.BarcodeDetector.getSupportedFormats) {
          try {
            var supported = await global.BarcodeDetector.getSupportedFormats();
            if (supported.indexOf('pdf417') >= 0) {
              var detector = new global.BarcodeDetector({ formats: ['pdf417'] });
              var stream = await openStream(constraints);
              video.srcObject = stream;
              await video.play();
              if (overlay.hidden) { stopCamera(); return; }
              setStatus('Scanning\u2026 hold the barcode on the BACK of your license flat in the frame, in good light. ' +
                'PDF417 is dense \u2014 give it a few seconds. No luck? Use a photo instead.');
              var gen = generation;
              nativeTimer = setInterval(async function () {
                if (gen !== generation || busy) return;
                try {
                  var codes = await detector.detect(video);
                  if (codes && codes.length) {
                    for (var k = 0; k < codes.length; k++) {
                      var text = codes[k].rawValue || '';
                      if (text && text.indexOf('ANSI ') >= 0) { acceptPayload(text); return; }
                    }
                  }
                } catch (e) { /* frame not ready yet — keep trying */ }
              }, 150);
              started = true;
            }
          } catch (e) { started = false; }
        }
        if (started) return;

        if (!global.ZXingBrowser) { cameraUnavailable(); return; }
        reader = reader || makeReader();
        if (!reader) { cameraUnavailable(); return; }
        try {
          controls = await reader.decodeFromConstraints(constraints, video, onDecode);
        } catch (e) {
          if (!constraints.video.deviceId) throw e;
          delete constraints.video.deviceId;
          controls = await reader.decodeFromConstraints(constraints, video, onDecode);
        }
        // Closed while the camera was starting: stop what we just started.
        if (overlay.hidden) { stopCamera(); return; }
        setStatus('Scanning\u2026 hold the barcode on the BACK of your license flat in the frame, in good light. ' +
          'PDF417 is dense \u2014 give it a few seconds. No luck? Use a photo instead.');
      } catch (e) {
        cameraUnavailable();
      }
    }

    function openScanner() {
      generation++;
      video.style.display = '';
      overlay.hidden = false;
      document.body.style.overflow = 'hidden';
      startCamera();
    }

    /* ----- Still photo: decode the PDF417 out of an image file ----- */

    function blobToImage(blob) {
      return new Promise(function (resolve, reject) {
        var url = URL.createObjectURL(blob);
        var img = new Image();
        img.onload = function () { resolve({ img: img, url: url }); };
        img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('image load failed')); };
        img.src = url;
      });
    }

    async function processPhoto(file) {
      var gen = generation;
      setBusy(true);
      setStatus('Reading the photo\u2026 looking for the license barcode.');
      try {
        var loaded = await blobToImage(file);
        var stillReader = makeReader();
        var text = null;
        if (stillReader) {
          try {
            var result = await stillReader.decodeFromImageElement(loaded.img);
            if (result) text = result.getText();
          } catch (e) { /* no readable barcode in the still */ }
        }
        URL.revokeObjectURL(loaded.url);
        if (gen !== generation) return; // closed meanwhile
        if (text && text.indexOf('ANSI ') >= 0) {
          acceptPayload(text);
        } else {
          failToPage('That photo didn\u2019t show a readable license barcode \u2014 try again in good light, ' +
            'or skip the scan and we\u2019ll verify at approval.');
        }
      } catch (e) {
        if (gen === generation) {
          failToPage('Couldn\u2019t read that photo \u2014 you can skip the scan and we\u2019ll verify at approval.');
        }
      } finally {
        if (gen === generation) setBusy(false);
      }
    }

    /* ----- Events ----- */

    scanBtn.addEventListener('click', openScanner);
    closeBtn.addEventListener('click', closeScanner);
    cancelBtn.addEventListener('click', closeScanner);
    overlay.addEventListener('click', function (e) { if (e.target === overlay) closeScanner(); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !overlay.hidden) closeScanner();
    });

    fileInput.addEventListener('change', function () {
      var file = fileInput.files && fileInput.files[0];
      fileInput.value = ''; // allow re-picking the same file later
      if (file) processPhoto(file);
    });
    if (photoLabel) photoLabel.addEventListener('click', function () { /* label natively opens the file input */ });

    if (skipBox) {
      skipBox.addEventListener('change', function () {
        if (skipBox.checked) {
          payloadInput.value = '';
          if (pageStatus) {
            pageStatus.textContent = 'No scan \u2014 your license will be verified at approval instead.';
            pageStatus.className = 'muted small';
          }
        }
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(typeof window !== 'undefined' ? window : this);
