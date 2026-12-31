import {
  Component,
  ElementRef,
  HostListener,
  OnDestroy,
  OnInit,
  ViewChild,
  computed,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TONGUE_TWISTERS } from './tonguetwisters';

export interface TongueTwister {
  id: number;
  title: string;
  text: string;
  difficulty: string;
  category: string;
  duration: number;
  recommendedSpeed: number;
}

export interface ScriptTemplate {
  id: string;
  label: string;
  content: string;
}

export interface SpeechLangOption {
  code: string;
  label: string;
}

export interface DiffToken {
  word: string;
  status: 'match' | 'missed' | 'extra';
}

export interface ComparisonResult {
  inlineTokens: DiffToken[];
  originalTokens: DiffToken[];
  spokenTokens: DiffToken[];
  matched: number;
  missed: number;
  extra: number;
  totalOriginal: number;
}

type DifficultyFilter = 'All' | 'Easy' | 'Medium' | 'Hard';
type AppMode = 'input' | 'recording' | 'preview';
type RecordingState = 'countdown' | 'recording' | 'paused';
type TextAlignMode = 'center' | 'left';
type CameraLayoutMode = 'split' | 'overlay';
type CompareViewMode = 'inline' | 'side-by-side';

const SCRIPT_STORAGE_KEY = 'speakreel-draft';
const SETTINGS_STORAGE_KEY = 'speakreel-settings';
const RING_CIRCUMFERENCE = 2 * Math.PI * 52;

const DEFAULT_SCRIPT = `Welcome to SpeakReel.

Read naturally toward the camera lens as each line glides past the eye-line marker.

Pause whenever you need a breath, and press Space to hold the scroll.

Say "stop recording" anytime to wrap your take hands-free.`;

const SCRIPT_TEMPLATES: ScriptTemplate[] = [
  {
    id: 'intro',
    label: 'Video Intro',
    content: `Here is something most people overlook when they start speaking on camera.

You don't need expensive lighting or a studio microphone to sound confident.

You just need clear structure, steady pacing, and a script that lets you keep your eyes near the lens.

In the next sixty seconds, I'll walk you through three habits that instantly improve delivery.`,
  },
  {
    id: 'pitch',
    label: '30s Pitch',
    content: `Hi, I'm building a simpler way for teams to turn rough ideas into clear updates.

Most status meetings run long because key decisions get buried in noise.

Our tool summarizes what changed, what's blocked, and what needs a decision in under a minute.

I'd love to show you a quick walkthrough this week.`,
  },
  {
    id: 'standup',
    label: 'Daily Update',
    content: `Quick update for today.

Yesterday I wrapped up the main layout changes and resolved the responsive issues on mobile.

Today I'm finishing integration tests and preparing the release checklist.

No blockers on my end — reach out if anything needs a closer look.`,
  },
  {
    id: 'outro',
    label: 'Outro CTA',
    content: `That wraps up today's walkthrough.

If one idea stood out, leave a quick note so I know what to cover next.

Thanks for watching, and I'll see you in the next recording.`,
  },
];

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [FormsModule],
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App implements OnInit, OnDestroy {
  readonly templates = SCRIPT_TEMPLATES;
  readonly speechLanguages: SpeechLangOption[] = [
    { code: 'en-US', label: 'EN-US' },
    { code: 'en-IN', label: 'EN-IN' },
    { code: 'en-GB', label: 'EN-GB' },
  ];
  readonly difficulties: DifficultyFilter[] = ['All', 'Easy', 'Medium', 'Hard'];
  readonly ringCircumference = RING_CIRCUMFERENCE;

  // Theme
  theme = signal<'light' | 'dark'>('light');

  // App state
  mode = signal<AppMode>('input');
  recordingState = signal<RecordingState>('countdown');
  errorMessage = signal<string | null>(null);
  copiedScript = signal(false);
  copiedTwister = signal(false);
  copiedTranscript = signal(false);
  compareView = signal<CompareViewMode>('inline');
  previewScrolling = signal(false);
  private previewOffset = signal(0);
  private previewRafId: number | null = null;

  // Script & teleprompter settings (persisted)
  scriptText = signal(DEFAULT_SCRIPT);
  fontSize = signal(40);
  scrollSpeed = signal(2);
  textAlign = signal<TextAlignMode>('center');
  cameraLayout = signal<CameraLayoutMode>('split');
  countdownDuration = signal<0 | 3 | 5>(3);
  mirrorCamera = signal(true);
  voiceStopEnabled = signal(true);
  speechLang = signal('en-IN');

  // Active recording snapshot
  isTongueTwister = signal(false);
  activePromptText = signal('');
  tongueTwisterText = signal('');
  tongueTwisterTitle = signal('');
  lastUsedFontSize = signal(40);
  lastUsedSpeed = signal(2);
  lastUsedAlign = signal<TextAlignMode>('center');
  lastUsedLayout = signal<CameraLayoutMode>('split');

  // Tongue twister browser
  selectedDifficulty = signal<DifficultyFilter>('All');
  selectedTwister = signal<TongueTwister>(TONGUE_TWISTERS[0]);
  readonly filteredTwisters = computed(() => {
    const diff = this.selectedDifficulty();
    return diff === 'All'
      ? TONGUE_TWISTERS
      : TONGUE_TWISTERS.filter((item) => item.difficulty === diff);
  });

  // Live recording metrics
  countdown = signal(3);
  recordingSeconds = signal(0);
  speechScore = signal(0);
  maxSpeechScore = signal(0);
  liveTranscript = signal('');
  recordedTranscript = signal('');
  speechSupported = signal(true);
  speechStatus = signal<'idle' | 'listening' | 'error'>('idle');
  speechError = signal<string | null>(null);
  videoUrl = signal<string | null>(null);

  readonly comparisonOriginalText = computed(() => {
    if (this.isTongueTwister()) {
      const base = this.tongueTwisterText().trim();
      return base ? [base, base, base, base].join('\n') : '';
    }
    return this.activePromptText() || this.scriptText();
  });

  readonly comparison = computed<ComparisonResult>(() =>
    this.computeWordDiff(this.comparisonOriginalText(), this.recordedTranscript())
  );

  // Computed script statistics
  readonly wordCount = computed(() => {
    const trimmed = this.scriptText().trim();
    return trimmed ? trimmed.split(/\s+/).length : 0;
  });

  readonly charCount = computed(() => this.scriptText().length);

  readonly sentenceCount = computed(() => {
    const matches = this.scriptText().trim().match(/[^.!?]+[.!?]+|[^.!?]+$/g);
    return matches ? matches.filter((s) => s.trim().length > 0).length : 0;
  });

  readonly estimatedReadTime = computed(() => {
    const words = this.wordCount();
    if (words === 0) return '0s';
    const seconds = Math.max(5, Math.round((words / 145) * 60));
    if (seconds < 60) return `~${seconds}s`;
    const mins = Math.floor(seconds / 60);
    const rem = seconds % 60;
    return rem > 0 ? `~${mins}m ${rem}s` : `~${mins}m`;
  });

  readonly previewFontSizePx = computed(() => Math.round(13 + (this.fontSize() - 20) * 0.22));
  readonly previewTransform = computed(() => `translateY(-${this.previewOffset()}px)`);

  readonly previewLines = computed(() => {
    const lines = this.scriptText()
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    return lines.length ? lines : ['Your script lines will scroll here during recording.'];
  });

  readonly scorePercentage = computed(() => {
    if (this.mode() === 'preview') {
      const cmp = this.comparison();
      if (cmp.totalOriginal > 0 && this.recordedTranscript().trim().length > 0) {
        return Math.min(100, Math.round((cmp.matched / cmp.totalOriginal) * 100));
      }
    }
    const max = this.maxSpeechScore();
    if (max === 0) return 0;
    return Math.min(100, Math.round((this.speechScore() / max) * 100));
  });

  readonly displayMatchedCount = computed(() => {
    if (this.mode() === 'preview' && this.recordedTranscript().trim().length > 0) {
      return this.comparison().matched;
    }
    return this.speechScore();
  });

  readonly displayTotalCount = computed(() => {
    if (this.mode() === 'preview' && this.comparison().totalOriginal > 0) {
      return this.comparison().totalOriginal;
    }
    return this.maxSpeechScore();
  });

  readonly accuracyTone = computed<'success' | 'amber' | 'danger'>(() => {
    const pct = this.scorePercentage();
    if (pct >= 80) return 'success';
    if (pct >= 50) return 'amber';
    return 'danger';
  });

  readonly accuracyLabel = computed(() => {
    const pct = this.scorePercentage();
    if (pct >= 90) return 'Clear & Accurate';
    if (pct >= 75) return 'Strong Delivery';
    if (pct >= 50) return 'Good Momentum';
    return 'Keep Practicing';
  });

  readonly ringDashOffset = computed(() => RING_CIRCUMFERENCE * (1 - this.scorePercentage() / 100));

  readonly formattedDuration = computed(() => {
    const total = this.recordingSeconds();
    const mins = Math.floor(total / 60)
      .toString()
      .padStart(2, '0');
    const secs = (total % 60).toString().padStart(2, '0');
    return `${mins}:${secs}`;
  });

  @ViewChild('cameraVideo', { static: false }) cameraVideo?: ElementRef<HTMLVideoElement>;
  @ViewChild('mergedCanvas', { static: false }) mergedCanvas?: ElementRef<HTMLCanvasElement>;

  private mediaStream: MediaStream | null = null;
  private mediaRecorder: MediaRecorder | null = null;
  private recordedChunks: Blob[] = [];
  private recognition: any = null;
  private recognitionRestartTimer: ReturnType<typeof setTimeout> | null = null;
  private recognitionFatalError = false;
  private expectedWords: string[] = [];
  private committedSegments: string[] = [];
  private sessionFinals: string[] = [];
  private sessionInterim = '';
  private hasFinalizedTranscript = false;
  private hasScriptEnded = false;
  private isRetrying = false;
  private isExiting = false;

  private countdownInterval: ReturnType<typeof setInterval> | null = null;
  private durationInterval: ReturnType<typeof setInterval> | null = null;
  private animationFrameId: number | null = null;
  private lastFrameTime = 0;
  private currentScrollY = 0;
  private textLines: string[] = [];
  private audioCtx: AudioContext | null = null;
  private activeObjectUrl: string | null = null;
  private copyTimers: ReturnType<typeof setTimeout>[] = [];

  ngOnInit(): void {
    this.initTheme();
    this.loadSavedState();
    this.checkSpeechSupport();
    this.pickRandomTwister(false);
  }

  ngOnDestroy(): void {
    this.copyTimers.forEach((t) => clearTimeout(t));
    this.stopPreviewScroll();
    this.clearTimers();
    this.stopSpeechRecognition();
    this.stopMediaRecorderSilently();
    this.stopCanvasLoop();
    this.stopCamera();
    this.revokeVideoUrl();

    if (this.audioCtx && this.audioCtx.state !== 'closed') {
      try {
        this.audioCtx.close();
      } catch {
        // Ignore close errors
      }
    }
  }

  @HostListener('window:resize')
  onWindowResize(): void {
    if (this.mode() === 'recording' && this.mergedCanvas) {
      this.configureCanvasAndText(this.recordingState() === 'countdown');
    }
  }

  @HostListener('window:keydown', ['$event'])
  onKeyDown(event: KeyboardEvent): void {
    if (this.mode() !== 'recording') return;
    if (event.code === 'Escape') {
      event.preventDefault();
      this.goHome();
    } else if (event.code === 'Space' && this.recordingState() !== 'countdown') {
      event.preventDefault();
      this.togglePause();
    }
  }

  // ---- Persistence & Theme ----

  private initTheme(): void {
    try {
      const saved = localStorage.getItem('speakreel-theme');
      const initial: 'light' | 'dark' = saved === 'dark' || saved === 'light' ? saved : 'light';
      this.applyTheme(initial);
    } catch {
      this.applyTheme('light');
    }
  }

  toggleTheme(): void {
    this.applyTheme(this.theme() === 'light' ? 'dark' : 'light');
  }

  private applyTheme(next: 'light' | 'dark'): void {
    this.theme.set(next);
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-theme', next);
      document
        .querySelector('meta[name="theme-color"]')
        ?.setAttribute('content', next === 'dark' ? '#0d0d0c' : '#f7f6f3');
    }
    try {
      localStorage.setItem('speakreel-theme', next);
    } catch {
      // Ignore storage errors
    }
  }

  private loadSavedState(): void {
    try {
      const draft = localStorage.getItem(SCRIPT_STORAGE_KEY);
      if (draft !== null) {
        this.scriptText.set(draft);
      }
      const rawSettings = localStorage.getItem(SETTINGS_STORAGE_KEY);
      if (rawSettings) {
        const s = JSON.parse(rawSettings);
        if (typeof s.fontSize === 'number') this.fontSize.set(s.fontSize);
        if (typeof s.scrollSpeed === 'number') this.scrollSpeed.set(s.scrollSpeed);
        if (s.textAlign === 'left' || s.textAlign === 'center') this.textAlign.set(s.textAlign);
        if (s.cameraLayout === 'split' || s.cameraLayout === 'overlay') {
          this.cameraLayout.set(s.cameraLayout);
        }
        if (s.countdownDuration === 0 || s.countdownDuration === 3 || s.countdownDuration === 5) {
          this.countdownDuration.set(s.countdownDuration);
        }
        if (typeof s.mirrorCamera === 'boolean') this.mirrorCamera.set(s.mirrorCamera);
        if (typeof s.voiceStopEnabled === 'boolean') this.voiceStopEnabled.set(s.voiceStopEnabled);
        if (typeof s.speechLang === 'string' && s.speechLang) this.speechLang.set(s.speechLang);
      }
    } catch {
      // Ignore corrupted localStorage
    }
  }

  private saveSettings(): void {
    try {
      localStorage.setItem(
        SETTINGS_STORAGE_KEY,
        JSON.stringify({
          fontSize: this.fontSize(),
          scrollSpeed: this.scrollSpeed(),
          textAlign: this.textAlign(),
          cameraLayout: this.cameraLayout(),
          countdownDuration: this.countdownDuration(),
          mirrorCamera: this.mirrorCamera(),
          voiceStopEnabled: this.voiceStopEnabled(),
          speechLang: this.speechLang(),
        })
      );
    } catch {
      // Ignore storage errors
    }
  }

  onScriptChange(value: string): void {
    this.scriptText.set(value);
    try {
      localStorage.setItem(SCRIPT_STORAGE_KEY, value);
    } catch {
      // Ignore storage errors
    }
  }

  updateFontSize(value: number): void {
    this.fontSize.set(value);
    this.saveSettings();
  }

  updateScrollSpeed(value: number): void {
    this.scrollSpeed.set(value);
    this.saveSettings();
  }

  setTextAlign(align: TextAlignMode): void {
    this.textAlign.set(align);
    this.saveSettings();
  }

  setCameraLayout(layout: CameraLayoutMode): void {
    this.cameraLayout.set(layout);
    this.saveSettings();
  }

  setCountdownDuration(seconds: 0 | 3 | 5): void {
    this.countdownDuration.set(seconds);
    this.saveSettings();
  }

  toggleMirrorCamera(): void {
    this.mirrorCamera.update((v) => !v);
    this.saveSettings();
  }

  toggleVoiceStop(): void {
    this.voiceStopEnabled.update((v) => !v);
    this.saveSettings();
  }

  setSpeechLang(code: string): void {
    this.speechLang.set(code);
    this.saveSettings();
  }

  // ---- Script Studio Tools ----

  applyTemplate(templateId: string): void {
    const found = this.templates.find((t) => t.id === templateId);
    if (!found) return;
    this.stopPreviewScroll();
    this.onScriptChange(found.content);
  }

  splitIntoLines(): void {
    const raw = this.scriptText().trim();
    if (!raw) return;
    const formatted = raw
      .replace(/([.!?])\s+(?=[A-Z0-9"“‘])/g, '$1\n\n')
      .replace(/\n{3,}/g, '\n\n');
    this.onScriptChange(formatted);
  }

  clearScript(): void {
    this.stopPreviewScroll();
    this.onScriptChange('');
  }

  importScriptFile(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        this.stopPreviewScroll();
        this.onScriptChange(reader.result);
      }
      input.value = '';
    };
    reader.onerror = () => {
      this.errorMessage.set('Could not read the selected file.');
      input.value = '';
    };
    reader.readAsText(file);
  }

  copyText(text: string, target: 'script' | 'twister' | 'transcript'): void {
    if (!text.trim() || !navigator.clipboard) return;
    navigator.clipboard
      .writeText(text)
      .then(() => {
        if (target === 'script') {
          this.copiedScript.set(true);
          this.copyTimers.push(setTimeout(() => this.copiedScript.set(false), 1600));
        } else if (target === 'twister') {
          this.copiedTwister.set(true);
          this.copyTimers.push(setTimeout(() => this.copiedTwister.set(false), 1600));
        } else {
          this.copiedTranscript.set(true);
          this.copyTimers.push(setTimeout(() => this.copiedTranscript.set(false), 1600));
        }
      })
      .catch(() => {});
  }

  sendTwisterToStudio(): void {
    const t = this.selectedTwister();
    this.stopPreviewScroll();
    this.onScriptChange(`${t.title}\n\n${t.text}\n\n${t.text}`);
  }

  togglePreviewScroll(): void {
    if (this.previewScrolling()) {
      this.stopPreviewScroll();
      return;
    }
    this.previewScrolling.set(true);
    this.previewOffset.set(0);
    let last = performance.now();
    const maxOffset = Math.max(80, this.previewLines().length * (this.previewFontSizePx() * 1.55));
    const step = (now: number) => {
      if (!this.previewScrolling()) return;
      const dt = Math.min(50, now - last);
      last = now;
      const next = this.previewOffset() + (this.scrollSpeed() * 0.42 * dt) / 16.667;
      if (next >= maxOffset) {
        this.previewOffset.set(0);
      } else {
        this.previewOffset.set(next);
      }
      this.previewRafId = requestAnimationFrame(step);
    };
    this.previewRafId = requestAnimationFrame(step);
  }

  private stopPreviewScroll(): void {
    this.previewScrolling.set(false);
    this.previewOffset.set(0);
    if (this.previewRafId !== null) {
      cancelAnimationFrame(this.previewRafId);
      this.previewRafId = null;
    }
  }

  setDifficulty(diff: DifficultyFilter): void {
    this.selectedDifficulty.set(diff);
    this.pickRandomTwister(true);
  }

  pickRandomTwister(avoidCurrent = true): void {
    const pool = this.filteredTwisters();
    if (!pool.length) return;
    if (pool.length === 1) {
      this.selectedTwister.set(pool[0]);
      return;
    }
    const currentId = this.selectedTwister().id;
    let next = pool[Math.floor(Math.random() * pool.length)];
    if (avoidCurrent) {
      let guard = 0;
      while (next.id === currentId && guard < 10) {
        next = pool[Math.floor(Math.random() * pool.length)];
        guard++;
      }
    }
    this.selectedTwister.set(next);
  }

  dismissError(): void {
    this.errorMessage.set(null);
  }

  difficultyTagClass(difficulty: string): string {
    if (difficulty === 'Easy') return 'tag-success';
    if (difficulty === 'Hard') return 'tag-danger';
    return 'tag-amber';
  }

  private checkSpeechSupport(): void {
    if (typeof window === 'undefined') {
      this.speechSupported.set(false);
      return;
    }
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    this.speechSupported.set(Boolean(SR));
  }

  // ---- Take Lifecycle ----

  startCustomTake(): void {
    if (!this.scriptText().trim()) {
      this.errorMessage.set('Add a script first, or start a Tongue Twister challenge.');
      return;
    }
    this.stopPreviewScroll();
    this.errorMessage.set(null);
    this.isTongueTwister.set(false);
    this.tongueTwisterText.set('');
    this.tongueTwisterTitle.set('');
    this.activePromptText.set(this.scriptText());
    this.lastUsedFontSize.set(this.fontSize());
    this.lastUsedSpeed.set(this.scrollSpeed());
    this.lastUsedAlign.set(this.textAlign());
    this.lastUsedLayout.set(this.cameraLayout());
    this.startTake();
  }

  startTongueTwister(): void {
    const twister = this.selectedTwister();
    this.stopPreviewScroll();
    this.errorMessage.set(null);
    this.isTongueTwister.set(true);
    this.tongueTwisterTitle.set(twister.title);
    this.tongueTwisterText.set(twister.text);
    this.activePromptText.set(`${twister.title}\n\n${twister.text}\n\n(Repeat 4 Times)`);
    this.lastUsedFontSize.set(Math.max(40, this.fontSize()));
    this.lastUsedSpeed.set(twister.recommendedSpeed * 2.5);
    this.lastUsedAlign.set('center');
    this.lastUsedLayout.set(this.cameraLayout());
    this.startTake();
  }

  private async startTake(): Promise<void> {
    this.revokeVideoUrl();
    this.stopMediaRecorderSilently();
    this.stopCamera();
    this.clearTimers();

    this.mode.set('recording');
    this.recordingState.set('countdown');
    this.countdown.set(this.countdownDuration());
    this.recordingSeconds.set(0);
    this.recordedChunks = [];
    this.hasScriptEnded = false;
    this.isExiting = false;
    this.isRetrying = false;

    if (!navigator.mediaDevices?.getUserMedia) {
      this.errorMessage.set('Camera and microphone APIs are not available in this browser.');
      this.mode.set('input');
      return;
    }

    try {
      this.mediaStream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
        audio: true,
      });
    } catch {
      this.errorMessage.set(
        'Camera and microphone permission is required to record. Please allow access and try again.'
      );
      this.mode.set('input');
      return;
    }

    if (this.mode() !== 'recording') {
      this.stopCamera();
      return;
    }

    this.waitForCanvasAndInit();
  }

  private waitForCanvasAndInit(attempt = 0): void {
    if (this.mode() !== 'recording') return;
    if (this.mergedCanvas && this.cameraVideo) {
      this.initializeRecording();
      return;
    }
    if (attempt < 20) {
      requestAnimationFrame(() => this.waitForCanvasAndInit(attempt + 1));
    } else {
      this.errorMessage.set('Could not initialize the recording canvas. Please try again.');
      this.goHome();
    }
  }

  private initializeRecording(): void {
    if (!this.mergedCanvas || !this.cameraVideo || !this.mediaStream) return;

    const canvas = this.mergedCanvas.nativeElement;
    const video = this.cameraVideo.nativeElement;
    video.srcObject = this.mediaStream;
    video.muted = true;
    video.play().catch(() => {});

    this.configureCanvasAndText(true);

    let combinedStream: MediaStream;
    try {
      const canvasStream = canvas.captureStream(30);
      combinedStream = new MediaStream([
        ...canvasStream.getTracks(),
        ...this.mediaStream.getAudioTracks(),
      ]);
    } catch {
      this.errorMessage.set('Failed to capture recording stream from the canvas.');
      this.goHome();
      return;
    }

    const mimeTypes = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
    let options: MediaRecorderOptions | undefined;
    for (const mimeType of mimeTypes) {
      if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(mimeType)) {
        options = { mimeType };
        break;
      }
    }

    this.mediaRecorder = new MediaRecorder(combinedStream, options);
    this.mediaRecorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) this.recordedChunks.push(e.data);
    };

    this.mediaRecorder.onstop = () => {
      if (this.isExiting) {
        this.isExiting = false;
        this.recordedChunks = [];
        return;
      }
      if (this.isRetrying) {
        this.isRetrying = false;
        this.startCountdown();
        return;
      }
      const blob = new Blob(this.recordedChunks, { type: options?.mimeType || 'video/webm' });
      this.finalizeTranscript();
      this.setVideoBlob(blob);
      this.mode.set('preview');
      this.clearDurationTimer();
      this.stopCamera();
      this.stopCanvasLoop();
    };

    this.startCanvasLoop();
    this.startCountdown();
  }

  private getCanvasScale(): number {
    const maxRes = 1920;
    const screenW = window.innerWidth;
    const screenH = window.innerHeight;
    const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 2.5));
    return Math.max(screenW * dpr, screenH * dpr) > maxRes
      ? maxRes / Math.max(screenW, screenH)
      : dpr;
  }

  private configureCanvasAndText(resetScroll: boolean): void {
    if (!this.mergedCanvas) return;
    const canvas = this.mergedCanvas.nativeElement;
    const scale = this.getCanvasScale();
    canvas.width = Math.round(window.innerWidth * scale);
    canvas.height = Math.round(window.innerHeight * scale);

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const effectiveFontSize = Math.min(this.lastUsedFontSize() * scale, (canvas.width * 0.8) / 8);
    ctx.font = `600 ${effectiveFontSize}px Inter, sans-serif`;
    const maxTextWidth = Math.min(canvas.width - 96 * scale, 960 * scale);
    this.textLines = this.prepareTextLines(ctx, this.activePromptText(), maxTextWidth);

    if (resetScroll) {
      const isLandscape = canvas.width > canvas.height;
      const isOverlay = this.lastUsedLayout() === 'overlay';
      const splitRatio = isOverlay ? 0.5 : isLandscape ? 0.36 : 0.46;
      const lineHeight = effectiveFontSize * 1.48;

      if (this.isTongueTwister()) {
        const totalTextHeight = this.textLines.length * lineHeight;
        this.currentScrollY = Math.max(
          lineHeight,
          (canvas.height * splitRatio - totalTextHeight) / 2 + lineHeight * 0.55
        );
      } else {
        this.currentScrollY = canvas.height * splitRatio + effectiveFontSize * 0.7;
      }
    }
  }

  startCountdown(): void {
    this.clearTimers();
    this.recordedChunks = [];
    this.recordingSeconds.set(0);
    this.speechScore.set(0);
    this.maxSpeechScore.set(0);
    this.liveTranscript.set('');
    this.recordedTranscript.set('');
    this.speechStatus.set('idle');
    this.speechError.set(null);
    this.committedSegments = [];
    this.sessionFinals = [];
    this.sessionInterim = '';
    this.recognitionFatalError = false;
    this.hasFinalizedTranscript = false;
    this.hasScriptEnded = false;
    this.configureCanvasAndText(true);

    const initial = this.countdownDuration();
    if (initial === 0) {
      this.beginActiveRecording();
      return;
    }

    this.recordingState.set('countdown');
    this.countdown.set(initial);
    this.playBeep(440, 'short');

    this.countdownInterval = setInterval(() => {
      const val = this.countdown();
      if (val > 1) {
        this.countdown.set(val - 1);
        this.playBeep(440, 'short');
      } else {
        if (this.countdownInterval) {
          clearInterval(this.countdownInterval);
          this.countdownInterval = null;
        }
        this.beginActiveRecording();
      }
    }, 1000);
  }

  private beginActiveRecording(): void {
    this.playBeep(880, 'long');
    this.recordingState.set('recording');
    this.startDurationTimer();
    this.startSpeechRecognition();
    if (this.mediaRecorder && this.mediaRecorder.state === 'inactive') {
      this.mediaRecorder.start(1000);
    }
  }

  private startDurationTimer(): void {
    this.clearDurationTimer();
    this.durationInterval = setInterval(() => {
      if (this.recordingState() === 'recording') {
        this.recordingSeconds.update((s) => s + 1);
      }
    }, 1000);
  }

  private clearDurationTimer(): void {
    if (this.durationInterval) {
      clearInterval(this.durationInterval);
      this.durationInterval = null;
    }
  }

  private clearTimers(): void {
    if (this.countdownInterval) {
      clearInterval(this.countdownInterval);
      this.countdownInterval = null;
    }
    this.clearDurationTimer();
  }

  togglePause(): void {
    if (this.recordingState() === 'recording') {
      if (this.mediaRecorder?.state === 'recording') this.mediaRecorder.pause();
      this.recordingState.set('paused');
      this.commitCurrentSession();
      this.liveTranscript.set('');
      this.stopSpeechRecognition();
    } else if (this.recordingState() === 'paused') {
      if (this.mediaRecorder?.state === 'paused') this.mediaRecorder.resume();
      this.recordingState.set('recording');
      this.lastFrameTime = performance.now();
      this.launchRecognitionSession();
    }
  }

  restartTake(): void {
    this.isRetrying = true;
    this.isExiting = false;
    this.clearTimers();
    this.stopSpeechRecognition();
    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      this.mediaRecorder.stop();
    } else {
      this.isRetrying = false;
      this.startCountdown();
    }
  }

  stopTake(): void {
    this.isRetrying = false;
    this.isExiting = false;
    this.clearTimers();
    this.finalizeTranscript();
    this.stopSpeechRecognition();
    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      this.mediaRecorder.stop();
    }
  }

  retake(): void {
    this.recordedChunks = [];
    this.startTake();
  }

  goHome(): void {
    this.isExiting = true;
    this.isRetrying = false;
    this.clearTimers();
    this.stopSpeechRecognition();
    this.stopMediaRecorderSilently();
    this.stopCanvasLoop();
    this.stopCamera();
    this.revokeVideoUrl();
    this.recordedChunks = [];
    this.speechScore.set(0);
    this.maxSpeechScore.set(0);
    this.liveTranscript.set('');
    this.recordedTranscript.set('');
    this.speechStatus.set('idle');
    this.speechError.set(null);
    this.committedSegments = [];
    this.sessionFinals = [];
    this.sessionInterim = '';
    this.recognitionFatalError = false;
    this.hasFinalizedTranscript = false;
    this.recordingSeconds.set(0);
    this.mode.set('input');
  }

  private setVideoBlob(blob: Blob): void {
    this.revokeVideoUrl();
    const url = URL.createObjectURL(blob);
    this.activeObjectUrl = url;
    this.videoUrl.set(url);
  }

  private revokeVideoUrl(): void {
    if (this.activeObjectUrl) {
      URL.revokeObjectURL(this.activeObjectUrl);
      this.activeObjectUrl = null;
    }
    this.videoUrl.set(null);
  }

  private stopMediaRecorderSilently(): void {
    if (this.mediaRecorder) {
      this.mediaRecorder.onstop = null;
      this.mediaRecorder.ondataavailable = null;
      if (this.mediaRecorder.state !== 'inactive') {
        try {
          this.mediaRecorder.stop();
        } catch {}
      }
      this.mediaRecorder = null;
    }
  }

  // ---- Audio ----

  private playBeep(frequency: number, type: 'short' | 'long'): void {
    try {
      if (!this.audioCtx) {
        const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
        if (!AudioCtx) return;
        this.audioCtx = new AudioCtx();
      }
      if (this.audioCtx.state === 'suspended') this.audioCtx.resume().catch(() => {});

      const osc = this.audioCtx.createOscillator();
      const gain = this.audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = frequency;
      osc.connect(gain);
      gain.connect(this.audioCtx.destination);

      const now = this.audioCtx.currentTime;
      const duration = type === 'short' ? 0.08 : 0.3;
      gain.gain.setValueAtTime(0, now);
      gain.gain.linearRampToValueAtTime(0.28, now + 0.015);
      gain.gain.setValueAtTime(0.28, now + duration - 0.015);
      gain.gain.linearRampToValueAtTime(0, now + duration);

      osc.start(now);
      osc.stop(now + duration);
    } catch {}
  }

  // ---- Canvas Renderer (Split & Overlay Modes) ----

  private prepareTextLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
    const paragraphs = text.split('\n');
    const lines: string[] = [];
    for (const para of paragraphs) {
      const cleaned = para.trim();
      if (!cleaned) {
        if (lines.length > 0 && lines[lines.length - 1] !== '') lines.push('');
        continue;
      }
      const words = cleaned.split(/\s+/);
      let currentLine = words[0];
      for (let i = 1; i < words.length; i++) {
        const candidate = `${currentLine} ${words[i]}`;
        if (ctx.measureText(candidate).width <= maxWidth) {
          currentLine = candidate;
        } else {
          lines.push(currentLine);
          currentLine = words[i];
        }
      }
      lines.push(currentLine);
      lines.push('');
    }
    return lines;
  }

  private startCanvasLoop(): void {
    this.lastFrameTime = performance.now();

    const draw = (now: number) => {
      if (this.mode() !== 'recording' || !this.mergedCanvas || !this.cameraVideo) return;

      const dt = Math.min(50, Math.max(0, now - this.lastFrameTime));
      this.lastFrameTime = now;
      const dtFactor = dt / 16.667;

      const canvas = this.mergedCanvas.nativeElement;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const video = this.cameraVideo.nativeElement;

      const isLandscape = canvas.width > canvas.height;
      const isOverlay = this.lastUsedLayout() === 'overlay';
      const splitRatio = isOverlay ? 0.52 : isLandscape ? 0.36 : 0.46;
      const textHeight = canvas.height * splitRatio;
      const videoStartY = isOverlay ? 0 : textHeight;
      const videoHeight = canvas.height - videoStartY;

      const scale = this.getCanvasScale();
      const scrollStep = this.lastUsedSpeed() * scale * dtFactor;
      const effectiveFontSize = Math.min(this.lastUsedFontSize() * scale, (canvas.width * 0.8) / 8);
      const lineHeight = effectiveFontSize * 1.48;
      const mirror = this.mirrorCamera();

      // Base fill
      ctx.fillStyle = '#0d0d0c';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      // Draw camera feed helper
      const drawCameraRegion = (startY: number, regionH: number, fullCover: boolean) => {
        if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || video.videoHeight === 0) return;
        const targetW = canvas.width;
        const vRatio = video.videoWidth / video.videoHeight;
        const cRatio = targetW / regionH;

        ctx.save();
        ctx.beginPath();
        ctx.rect(0, startY, targetW, regionH);
        ctx.clip();

        let coverW: number;
        let coverH: number;
        if (vRatio > cRatio) {
          coverH = regionH;
          coverW = regionH * vRatio;
        } else {
          coverW = targetW;
          coverH = targetW / vRatio;
        }
        const coverX = (targetW - coverW) / 2;
        const coverY = startY + (regionH - coverH) / 2;

        const paint = (dx: number, dy: number, dw: number, dh: number) => {
          ctx.save();
          if (mirror) {
            ctx.translate(targetW, 0);
            ctx.scale(-1, 1);
            ctx.drawImage(video, targetW - dw - dx, dy, dw, dh);
          } else {
            ctx.drawImage(video, dx, dy, dw, dh);
          }
          ctx.restore();
        };

        if (isLandscape && !fullCover) {
          ctx.save();
          try {
            ctx.filter = 'blur(20px) brightness(0.32)';
          } catch {}
          paint(coverX, coverY, coverW, coverH);
          ctx.restore();

          let containW: number;
          let containH: number;
          if (vRatio > cRatio) {
            containW = targetW;
            containH = targetW / vRatio;
          } else {
            containH = regionH;
            containW = regionH * vRatio;
          }
          paint((targetW - containW) / 2, startY + (regionH - containH) / 2, containW, containH);
        } else {
          paint(coverX, coverY, coverW, coverH);
        }
        ctx.restore();
      };

      // Draw camera first for overlay mode
      drawCameraRegion(videoStartY, videoHeight, isOverlay);

      // Overlay scrim for crisp text legibility on full camera
      if (isOverlay) {
        const scrim = ctx.createLinearGradient(0, 0, 0, textHeight + 60 * scale);
        scrim.addColorStop(0, 'rgba(13, 13, 12, 0.78)');
        scrim.addColorStop(0.7, 'rgba(13, 13, 12, 0.56)');
        scrim.addColorStop(1, 'rgba(13, 13, 12, 0)');
        ctx.fillStyle = scrim;
        ctx.fillRect(0, 0, canvas.width, textHeight + 60 * scale);
      }

      // Eye-line reading guide
      const eyeLineY = textHeight * 0.46;
      ctx.save();
      ctx.fillStyle = isOverlay ? 'rgba(243, 242, 238, 0.08)' : 'rgba(243, 242, 238, 0.055)';
      ctx.fillRect(0, eyeLineY - lineHeight * 0.55, canvas.width, lineHeight * 1.1);
      ctx.fillStyle = '#ef4444';
      const marker = 6 * scale;
      ctx.beginPath();
      ctx.moveTo(16 * scale, eyeLineY - marker);
      ctx.lineTo(16 * scale + marker * 1.35, eyeLineY);
      ctx.lineTo(16 * scale, eyeLineY + marker);
      ctx.closePath();
      ctx.fill();
      ctx.restore();

      // Teleprompter text
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, canvas.width, textHeight);
      ctx.clip();

      const align = this.lastUsedAlign();
      const maxTextWidth = Math.min(canvas.width - 96 * scale, 960 * scale);
      const drawX = align === 'left' ? (canvas.width - maxTextWidth) / 2 : canvas.width / 2;

      ctx.fillStyle = '#f3f2ee';
      ctx.textAlign = align;
      ctx.textBaseline = 'middle';
      ctx.font = `600 ${effectiveFontSize}px Inter, sans-serif`;
      if (isOverlay) {
        ctx.shadowColor = 'rgba(0, 0, 0, 0.75)';
        ctx.shadowBlur = 12 * scale;
      }

      let y = this.currentScrollY;
      for (const line of this.textLines) {
        if (y > -lineHeight && y < textHeight + lineHeight) {
          ctx.fillText(line, drawX, y);
        }
        y += lineHeight;
      }
      ctx.shadowBlur = 0;

      if (!isOverlay) {
        const fadeSize = Math.min(44 * scale, textHeight * 0.22);
        const topFade = ctx.createLinearGradient(0, 0, 0, fadeSize);
        topFade.addColorStop(0, '#0d0d0c');
        topFade.addColorStop(1, 'rgba(13, 13, 12, 0)');
        ctx.fillStyle = topFade;
        ctx.fillRect(0, 0, canvas.width, fadeSize);

        const bottomFade = ctx.createLinearGradient(0, textHeight - fadeSize, 0, textHeight);
        bottomFade.addColorStop(0, 'rgba(13, 13, 12, 0)');
        bottomFade.addColorStop(1, '#0d0d0c');
        ctx.fillStyle = bottomFade;
        ctx.fillRect(0, textHeight - fadeSize, canvas.width, fadeSize);
      }
      ctx.restore();

      if (!isOverlay) {
        ctx.fillStyle = '#262522';
        ctx.fillRect(0, textHeight - Math.max(1, scale), canvas.width, Math.max(1, scale));
      }

      if (this.recordingState() === 'recording' && !this.isTongueTwister()) {
        this.currentScrollY -= scrollStep;
        const bottomOfTextY = this.currentScrollY + this.textLines.length * lineHeight;
        if (!this.hasScriptEnded && bottomOfTextY < 0 && this.textLines.length > 0) {
          this.hasScriptEnded = true;
          this.stopTake();
          return;
        }
      }

      this.animationFrameId = requestAnimationFrame(draw);
    };

    this.animationFrameId = requestAnimationFrame(draw);
  }

  private stopCanvasLoop(): void {
    if (this.animationFrameId !== null) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = null;
    }
  }

  private stopCamera(): void {
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach((track) => track.stop());
      this.mediaStream = null;
    }
  }

  // ---- Transcript & Word-Level Diff Comparison ----

  private normalizeWord(raw: string): string {
    return raw
      .replace(/[\u2018\u2019]/g, "'")
      .toLowerCase()
      .replace(/[^\w']/g, '');
  }

  private tokenizeDisplay(text: string): { display: string; norm: string }[] {
    return text
      .split(/\s+/)
      .map((display) => ({ display, norm: this.normalizeWord(display) }))
      .filter((token) => token.norm.length > 0);
  }

  computeWordDiff(originalText: string, spokenText: string): ComparisonResult {
    const orig = this.tokenizeDisplay(originalText);
    const spk = this.tokenizeDisplay(spokenText);

    if (!orig.length && !spk.length) {
      return {
        inlineTokens: [],
        originalTokens: [],
        spokenTokens: [],
        matched: 0,
        missed: 0,
        extra: 0,
        totalOriginal: 0,
      };
    }

    const m = orig.length;
    const n = spk.length;
    const inlineTokens: DiffToken[] = [];
    const originalTokens: DiffToken[] = [];
    const spokenTokens: DiffToken[] = [];
    let matched = 0;
    let missed = 0;
    let extra = 0;

    if (m * n <= 250000) {
      // Exact LCS diff for crisp, accurate comparison
      const stride = n + 1;
      const dp = new Uint16Array((m + 1) * stride);

      for (let i = m - 1; i >= 0; i--) {
        for (let j = n - 1; j >= 0; j--) {
          if (orig[i].norm === spk[j].norm) {
            dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)] + 1;
          } else {
            const down = dp[(i + 1) * stride + j];
            const right = dp[i * stride + (j + 1)];
            dp[i * stride + j] = down >= right ? down : right;
          }
        }
      }

      let i = 0;
      let j = 0;
      while (i < m && j < n) {
        if (orig[i].norm === spk[j].norm) {
          inlineTokens.push({ word: orig[i].display, status: 'match' });
          originalTokens.push({ word: orig[i].display, status: 'match' });
          spokenTokens.push({ word: spk[j].display, status: 'match' });
          matched++;
          i++;
          j++;
        } else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
          inlineTokens.push({ word: orig[i].display, status: 'missed' });
          originalTokens.push({ word: orig[i].display, status: 'missed' });
          missed++;
          i++;
        } else {
          inlineTokens.push({ word: spk[j].display, status: 'extra' });
          spokenTokens.push({ word: spk[j].display, status: 'extra' });
          extra++;
          j++;
        }
      }
      while (i < m) {
        inlineTokens.push({ word: orig[i].display, status: 'missed' });
        originalTokens.push({ word: orig[i].display, status: 'missed' });
        missed++;
        i++;
      }
      while (j < n) {
        inlineTokens.push({ word: spk[j].display, status: 'extra' });
        spokenTokens.push({ word: spk[j].display, status: 'extra' });
        extra++;
        j++;
      }
    } else {
      // Fast linear fallback for very large scripts
      let j = 0;
      for (let i = 0; i < m; i++) {
        let foundAt = -1;
        for (let k = j; k < Math.min(j + 12, n); k++) {
          if (orig[i].norm === spk[k].norm) {
            foundAt = k;
            break;
          }
        }
        if (foundAt !== -1) {
          for (let k = j; k < foundAt; k++) {
            inlineTokens.push({ word: spk[k].display, status: 'extra' });
            spokenTokens.push({ word: spk[k].display, status: 'extra' });
            extra++;
          }
          inlineTokens.push({ word: orig[i].display, status: 'match' });
          originalTokens.push({ word: orig[i].display, status: 'match' });
          spokenTokens.push({ word: spk[foundAt].display, status: 'match' });
          matched++;
          j = foundAt + 1;
        } else {
          inlineTokens.push({ word: orig[i].display, status: 'missed' });
          originalTokens.push({ word: orig[i].display, status: 'missed' });
          missed++;
        }
      }
      while (j < n) {
        inlineTokens.push({ word: spk[j].display, status: 'extra' });
        spokenTokens.push({ word: spk[j].display, status: 'extra' });
        extra++;
        j++;
      }
    }

    return {
      inlineTokens,
      originalTokens,
      spokenTokens,
      matched,
      missed,
      extra,
      totalOriginal: m,
    };
  }

  private commitCurrentSession(): void {
    if (this.sessionFinals.length > 0) {
      this.committedSegments.push(...this.sessionFinals);
      this.sessionFinals = [];
    }
    const interim = this.sessionInterim.trim();
    if (interim) {
      this.committedSegments.push(interim);
      this.sessionInterim = '';
    }
  }

  private getCombinedTranscript(): string {
    return [...this.committedSegments, ...this.sessionFinals, this.sessionInterim.trim()]
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private finalizeTranscript(): void {
    if (this.hasFinalizedTranscript) return;
    this.hasFinalizedTranscript = true;
    this.commitCurrentSession();
    let full = this.committedSegments.join(' ').replace(/\s+/g, ' ').trim();
    if (this.voiceStopEnabled()) {
      full = full
        .replace(/\b(video recording stop|recording stop|stop the recording|stop recording)\b[.!?]*\s*$/i, '')
        .trim();
    }
    this.recordedTranscript.set(full);
  }

  // ---- Speech Recognition ----

  private startSpeechRecognition(): void {
    const clean = (str: string) =>
      str
        .split(/\s+/)
        .map((w) => this.normalizeWord(w))
        .filter(Boolean);

    if (this.isTongueTwister()) {
      const base = clean(this.tongueTwisterText());
      this.expectedWords = [...base, ...base, ...base, ...base];
    } else {
      this.expectedWords = clean(this.activePromptText());
    }

    this.maxSpeechScore.set(this.expectedWords.length);
    this.speechScore.set(0);
    this.speechError.set(null);
    this.recognitionFatalError = false;

    const SpeechRecognition =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognition) {
      this.speechSupported.set(false);
      this.speechStatus.set('error');
      this.speechError.set(
        'Speech recognition is not supported in this browser. Try Chrome or Edge.'
      );
      return;
    }

    this.launchRecognitionSession();
  }

  private launchRecognitionSession(): void {
    if (this.recognitionFatalError || this.recordingState() !== 'recording') return;

    const SpeechRecognition =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognition) return;

    this.stopSpeechRecognition();

    const rec = new SpeechRecognition();
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    rec.lang = this.speechLang();
    this.recognition = rec;

    rec.onstart = () => {
      if (this.recognition !== rec) return;
      this.speechStatus.set('listening');
      this.speechError.set(null);
    };

    rec.onresult = (event: any) => {
      if (this.recognition !== rec) return;

      const finals: string[] = [];
      let interim = '';

      for (let i = 0; i < event.results.length; i++) {
        const chunk: string = (event.results[i][0]?.transcript || '').trim();
        if (!chunk) continue;
        if (event.results[i].isFinal) {
          finals.push(chunk);
        } else {
          interim = interim ? `${interim} ${chunk}` : chunk;
        }
      }

      this.sessionFinals = finals;
      this.sessionInterim = interim;

      const full = this.getCombinedTranscript();
      const tail = full.length > 90 ? full.slice(-90) : full;
      this.liveTranscript.set(tail);

      if (this.voiceStopEnabled()) {
        const tailLower = (interim || finals[finals.length - 1] || '').toLowerCase();
        if (
          tailLower.includes('video recording stop') ||
          tailLower.includes('recording stop') ||
          tailLower.includes('stop recording') ||
          tailLower.includes('stop the recording')
        ) {
          if (!this.hasScriptEnded) {
            this.hasScriptEnded = true;
            this.stopTake();
            return;
          }
        }
      }

      // Update live match count from full transcript
      const cmp = this.computeWordDiff(this.comparisonOriginalText(), full);
      this.speechScore.set(cmp.matched);
      this.speechStatus.set('listening');
    };

    rec.onerror = (event: any) => {
      if (this.recognition !== rec) return;
      const code: string = event?.error || 'unknown';
      console.warn('[SpeakReel SpeechRecognition] error:', code);

      if (code === 'no-speech' || code === 'aborted') {
        // Recoverable — let onend restart smoothly
        return;
      }

      if (code === 'not-allowed' || code === 'service-not-allowed') {
        this.recognitionFatalError = true;
        this.speechStatus.set('error');
        this.speechError.set(
          'Speech recognition permission was denied. Check browser microphone permissions.'
        );
      } else if (code === 'network') {
        this.recognitionFatalError = true;
        this.speechStatus.set('error');
        this.speechError.set(
          'Browser speech service unreachable (network error). Brave/offline mode often blocks it — try Chrome or Edge online.'
        );
      } else if (code === 'audio-capture') {
        this.recognitionFatalError = true;
        this.speechStatus.set('error');
        this.speechError.set('No working microphone was detected for speech recognition.');
      } else {
        this.speechStatus.set('error');
        this.speechError.set(`Speech recognition error (${code}).`);
      }
    };

    rec.onend = () => {
      if (this.recognition !== rec) return;
      this.commitCurrentSession();
      this.recognition = null;

      if (this.recordingState() === 'recording' && !this.recognitionFatalError) {
        if (this.recognitionRestartTimer) clearTimeout(this.recognitionRestartTimer);
        this.recognitionRestartTimer = setTimeout(() => {
          this.recognitionRestartTimer = null;
          if (this.recordingState() === 'recording' && !this.recognitionFatalError) {
            this.launchRecognitionSession();
          }
        }, 250);
      }
    };

    try {
      rec.start();
    } catch (err) {
      console.warn('[SpeakReel SpeechRecognition] start failed:', err);
      this.speechStatus.set('error');
      this.speechError.set('Could not start browser speech recognition.');
    }
  }

  private stopSpeechRecognition(): void {
    if (this.recognitionRestartTimer) {
      clearTimeout(this.recognitionRestartTimer);
      this.recognitionRestartTimer = null;
    }
    if (this.recognition) {
      const active = this.recognition;
      this.recognition = null;
      active.onstart = null;
      active.onend = null;
      active.onresult = null;
      active.onerror = null;
      try {
        active.stop();
      } catch {}
    }
  }
}
