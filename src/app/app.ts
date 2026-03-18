import { Component, signal, ViewChild, ElementRef, AfterViewInit, OnDestroy, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { CommonModule } from '@angular/common';
import { TONGUE_TWISTERS } from './tonguetwisters';
import { BG_IMAGES } from './bg-images';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [FormsModule, CommonModule],
  templateUrl: './app.html',
  styleUrl: './app.css'
})
export class App implements OnInit, OnDestroy {
  bgImages = BG_IMAGES;

  currentBgIndex = signal(0);
  private bgInterval: any;

  mode = signal<'input' | 'recording' | 'preview'>('input');
  recordingState = signal<'countdown' | 'recording' | 'paused'>('countdown');
  countdown = signal(5);
  
  speechScore = signal(0);
  maxSpeechScore = signal(0);
  liveTranscript = signal('');
  get scorePercentage() {
      if (this.maxSpeechScore() === 0) return 0;
      return Math.round((this.speechScore() / this.maxSpeechScore()) * 100);
  }
  
  isTongueTwister = signal(false);
  tongueTwisterText = signal('');
  
  private recognition: any = null;
  private expectedWords: string[] = [];
  private lastFinalScriptIndex = 0;
  private lastFinalScore = 0;
  private hasScriptEnded = false;

  private countdownInterval: any;
  private isRetrying = false;
  
  scriptText = signal(`Welcome to SpeakReel!\n\nThis is your script.\nRead here while you record yourself.\nDon't forget to smile!\n\nYou can customize the speed and text before starting.`);
  fontSize = signal(40);
  scrollSpeed = signal(2);
  
  videoUrl = signal<string | null>(null);

  @ViewChild('cameraVideo', { static: false }) cameraVideo!: ElementRef<HTMLVideoElement>;
  @ViewChild('mergedCanvas', { static: false }) mergedCanvas!: ElementRef<HTMLCanvasElement>;

  private mediaStream: MediaStream | null = null;
  private mediaRecorder: MediaRecorder | null = null;
  private recordedChunks: Blob[] = [];
  
  private animationFrameId: number | null = null;
  private currentScrollY = 0;
  private textLines: string[] = [];
  private audioCtx: AudioContext | null = null;

  ngOnInit() {
    this.bgInterval = setInterval(() => {
      this.currentBgIndex.update(idx => (idx + 1) % this.bgImages.length);
    }, 10000);
  }

  ngOnDestroy() {
    clearInterval(this.bgInterval);
    if (this.audioCtx && this.audioCtx.state !== 'closed') {
      try { this.audioCtx.close(); } catch(e) {}
    }
    this.stopCamera();
    this.stopCanvasLoop();
    this.stopSpeechRecognition();
  }

  async startTake() {
    this.mode.set('recording');
    this.recordingState.set('countdown');
    this.countdown.set(5);
    this.recordedChunks = [];
    this.hasScriptEnded = false;
    
    try {
      this.mediaStream = await navigator.mediaDevices.getUserMedia({
        video: { width: 1280, height: 720 },
        audio: true
      });
    } catch (e) {
      console.error('Error accessing media devices.', e);
      alert('Camera and Microphone access is required to use SpeakReel.');
      this.mode.set('input');
      return;
    }

    setTimeout(() => {
      this.initializeRecording();
    }, 100);
  }

  startCustomTake() {
    this.isTongueTwister.set(false);
    this.startTake();
  }

  startTongueTwister() {
    this.isTongueTwister.set(true);
    const randomIndex = Math.floor(Math.random() * TONGUE_TWISTERS.length);
    const twister = TONGUE_TWISTERS[randomIndex];
    
    this.tongueTwisterText.set(twister.text);
    this.scriptText.set(twister.title + "\n\n" + twister.text + "\n\n(Repeat 4 Times)");
    
    let defaultFont = this.fontSize();
    if (defaultFont < 40) defaultFont = 40; // bump up slightly for short twisters
    this.fontSize.set(defaultFont);
    
    // map the 1.0 - 1.3 speed to our scrollSpeed scale (usually 2-5)
    this.scrollSpeed.set(twister.recommendedSpeed * 2.5);
    
    this.startTake();
  }

  private initializeRecording() {
    if (!this.mergedCanvas || !this.cameraVideo) return;
    
    const canvas = this.mergedCanvas.nativeElement;
    
    // Scale the canvas dynamically to screen resolution bounds for HQ WebM native saves 
    const maxRes = 1920;
    const screenW = window.innerWidth;
    const screenH = window.innerHeight;
    const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 2.5));
    
    let scale = dpr;
    if (Math.max(screenW * dpr, screenH * dpr) > maxRes) {
      scale = maxRes / Math.max(screenW, screenH);
    }
    
    canvas.width = Math.round(screenW * scale);
    canvas.height = Math.round(screenH * scale);
    const ctx = canvas.getContext('2d')!;

    // Start video playback
    const video = this.cameraVideo.nativeElement;
    video.srcObject = this.mediaStream;
    video.muted = true;
    video.play();

    // Prepare text ensuring we dynamically limit extreme font scaling on narrow portrait screens
    const effectiveFontSize = Math.min(this.fontSize() * scale, (canvas.width * 0.8) / 8); 
    const scrollSpeedPixels = (this.scrollSpeed() * scale);
    
    ctx.font = `bold ${effectiveFontSize}px Inter, sans-serif`;
    this.textLines = this.prepareTextLines(ctx, this.scriptText(), Math.min(canvas.width - (60 * scale), 800 * scale));
    const isLandscape = canvas.width > canvas.height;
    const splitRatio = isLandscape ? 0.35 : 0.5;
    
    if (this.isTongueTwister()) {
      const lineHeight = effectiveFontSize * 1.5;
      const totalTextHeight = this.textLines.length * lineHeight;
      this.currentScrollY = Math.max(lineHeight, (canvas.height * splitRatio - totalTextHeight) / 2 + lineHeight);
    } else {
      this.currentScrollY = (canvas.height * splitRatio) + effectiveFontSize;
    }

    // Setup MediaRecorder
    let combinedStream: MediaStream;
    try {
      const canvasStream = canvas.captureStream(30);
      const audioTracks = this.mediaStream!.getAudioTracks();
      combinedStream = new MediaStream([...canvasStream.getTracks(), ...audioTracks]);
    } catch (e) {
      console.error('Failed to capture stream from canvas', e);
      return;
    }

    const mimeTypes = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
    let options: MediaRecorderOptions | undefined;
    
    for (const mimeType of mimeTypes) {
      if (MediaRecorder.isTypeSupported(mimeType)) {
        options = { mimeType };
        break;
      }
    }

    this.mediaRecorder = new MediaRecorder(combinedStream, options);
    this.mediaRecorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) {
        this.recordedChunks.push(e.data);
      }
    };
    
    this.mediaRecorder.onstop = () => {
      if (this.isRetrying) {
        this.isRetrying = false;
        this.startCountdown();
      } else {
        const blob = new Blob(this.recordedChunks, { type: options?.mimeType || 'video/webm' });
        this.videoUrl.set(URL.createObjectURL(blob));
        this.mode.set('preview');
        this.stopCamera();
        this.stopCanvasLoop();
      }
    };

    this.startCanvasLoop();
    this.startCountdown();
  }

  startCountdown() {
    this.recordingState.set('countdown');
    this.countdown.set(5);
    this.playBeep(440, 'short');
    this.recordedChunks = [];
    this.speechScore.set(0);
    this.liveTranscript.set('');
    this.hasScriptEnded = false;
    clearInterval(this.countdownInterval);
    
    if (this.mergedCanvas) {
      const canvas = this.mergedCanvas.nativeElement;
      const ctx = canvas.getContext('2d')!;
      
      const screenW = window.innerWidth;
      const screenH = window.innerHeight;
      const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 2.5));
      const maxRes = 1920;
      let scale = dpr;
      if (Math.max(screenW * dpr, screenH * dpr) > maxRes) {
        scale = maxRes / Math.max(screenW, screenH);
      }
      
      const effectiveFontSize = Math.min(this.fontSize() * scale, (canvas.width * 0.8) / 8);
      ctx.font = `bold ${effectiveFontSize}px Inter, sans-serif`;
      
      // Constraint width to 800px approx depending on scale for comfortable readability
      this.textLines = this.prepareTextLines(ctx, this.scriptText(), Math.min(canvas.width - (60 * scale), 800 * scale));
      
      const isLandscape = canvas.width > canvas.height;
      const splitRatio = isLandscape ? 0.35 : 0.5;
      if (this.isTongueTwister()) {
        const lineHeight = effectiveFontSize * 1.5;
        const totalTextHeight = this.textLines.length * lineHeight;
        this.currentScrollY = Math.max(lineHeight, (canvas.height * splitRatio - totalTextHeight) / 2 + lineHeight);
      } else {
        this.currentScrollY = (canvas.height * splitRatio) + effectiveFontSize;
      }
    }
    
    this.countdownInterval = setInterval(() => {
        const val = this.countdown();
        if (val > 1) {
            this.countdown.set(val - 1);
            this.playBeep(440, 'short');
        } else {
            clearInterval(this.countdownInterval);
            this.playBeep(880, 'long');
            this.recordingState.set('recording');
            this.startSpeechRecognition();
            if (this.mediaRecorder && this.mediaRecorder.state === 'inactive') {
                this.mediaRecorder.start(1000);
            }
        }
    }, 1000);
  }

  togglePause() {
    if (this.recordingState() === 'recording') {
      this.mediaRecorder?.pause();
      this.recordingState.set('paused');
      if (this.recognition) {
        try { this.recognition.stop(); } catch(e) {}
      }
    } else if (this.recordingState() === 'paused') {
      this.mediaRecorder?.resume();
      this.recordingState.set('recording');
      if (this.recognition) {
        try { this.recognition.start(); } catch(e) {}
      }
    }
  }

  restartTake() {
    this.isRetrying = true;
    clearInterval(this.countdownInterval);
    this.stopSpeechRecognition();
    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      this.mediaRecorder.stop();
    } else {
      this.isRetrying = false;
      this.startCountdown();
    }
  }

  stopTake() {
    this.isRetrying = false;
    clearInterval(this.countdownInterval);
    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      this.mediaRecorder.stop();
    }
    this.stopSpeechRecognition();
  }

  retake() {
    this.recordedChunks = [];
    this.startTake();
  }

  goHome() {
    this.mode.set('input');
    this.videoUrl.set(null);
    this.recordedChunks = [];
    this.stopCamera();
    this.stopCanvasLoop();
    this.stopSpeechRecognition();
    clearInterval(this.countdownInterval);
  }

  private playBeep(frequency: number, type: 'short' | 'long') {
    if (!this.audioCtx) {
      this.audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
    }
    if (this.audioCtx.state === 'suspended') {
      this.audioCtx.resume();
    }
    
    const oscillator = this.audioCtx.createOscillator();
    const gainNode = this.audioCtx.createGain();
    
    oscillator.type = 'sine';
    oscillator.frequency.value = frequency;
    
    oscillator.connect(gainNode);
    gainNode.connect(this.audioCtx.destination);
    
    const now = this.audioCtx.currentTime;
    const duration = type === 'short' ? 0.1 : 0.4;
    
    gainNode.gain.setValueAtTime(0, now);
    gainNode.gain.linearRampToValueAtTime(0.5, now + 0.02);
    gainNode.gain.setValueAtTime(0.5, now + duration - 0.02);
    gainNode.gain.linearRampToValueAtTime(0, now + duration);
    
    oscillator.start(now);
    oscillator.stop(now + duration);
  }

  private prepareTextLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
    const paragraphs = text.split('\n');
    const lines: string[] = [];

    for (const para of paragraphs) {
      if (para.trim() === '') {
        if (lines.length > 0 && lines[lines.length - 1] !== '') {
          lines.push('');
        }
        continue;
      }
      const words = para.split(' ');
      let currentLine = words[0];

      for (let i = 1; i < words.length; i++) {
        const word = words[i];
        const width = ctx.measureText(currentLine + " " + word).width;
        if (width < maxWidth) {
          currentLine += " " + word;
        } else {
          lines.push(currentLine);
          currentLine = word;
        }
      }
      lines.push(currentLine);
      lines.push(''); // Always leave breathing room after paragraphs
    }
    return lines;
  }

  private startCanvasLoop() {
    const draw = () => {
      if (this.mode() !== 'recording') return;
      if (!this.mergedCanvas || !this.cameraVideo) return;
      
      const canvas = this.mergedCanvas.nativeElement;
      const ctx = canvas.getContext('2d')!;
      const video = this.cameraVideo.nativeElement;

      const isLandscape = canvas.width > canvas.height;
      
      // On laptop (landscape), let text take 35% of top space, camera 65%. On mobile, 50/50.
      const splitRatio = isLandscape ? 0.35 : 0.5;
      const textHeight = canvas.height * splitRatio;
      const videoHeight = canvas.height * (1 - splitRatio);

      const screenW = window.innerWidth;
      const screenH = window.innerHeight;
      const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 2.5));
      let scale = dpr;
      if (Math.max(screenW * dpr, screenH * dpr) > 1920) {
        scale = 1920 / Math.max(screenW, screenH);
      }
      const scrollSpeedPixels = this.scrollSpeed() * scale;
      const effectiveFontSize = Math.min(this.fontSize() * scale, (canvas.width * 0.8) / 8);

      // Clear layout
      ctx.fillStyle = '#111';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      // Draw scrolling text in top area
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `bold ${effectiveFontSize}px Inter, sans-serif`;
      
      const lineHeight = effectiveFontSize * 1.5;
      let y = this.currentScrollY;

      ctx.save();
      // Clip text to top area
      ctx.beginPath();
      ctx.rect(0, 0, canvas.width, textHeight);
      ctx.clip();
      
      for (const line of this.textLines) {
        if (y > -lineHeight && y < textHeight + lineHeight) {
          ctx.fillText(line, canvas.width / 2, y);
        }
        y += lineHeight;
      }
      ctx.restore();

      if (this.recordingState() === 'recording') {
        if (!this.isTongueTwister()) {
          this.currentScrollY -= scrollSpeedPixels;
          
          const totalTextHeight = this.textLines.length * lineHeight;
          const bottomOfTextY = this.currentScrollY + totalTextHeight;
          if (!this.hasScriptEnded && bottomOfTextY < 0 && this.textLines.length > 0) {
             this.hasScriptEnded = true;
             this.stopTake();
          }
        }
      }

      // Draw bottom area video
      if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
        const targetWidth = canvas.width;
        const targetHeight = videoHeight;
        
        const vRatio = video.videoWidth / video.videoHeight;
        const cRatio = targetWidth / targetHeight;
        
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, textHeight, targetWidth, targetHeight);
        ctx.clip();

        // 1. Calculate COVER dimensions (used for mobile OR background on laptop)
        let coverWidth, coverHeight;
        if (vRatio > cRatio) {
          coverHeight = targetHeight;
          coverWidth = targetHeight * vRatio;
        } else {
          coverWidth = targetWidth;
          coverHeight = targetWidth / vRatio;
        }
        
        const coverOffsetX = (targetWidth - coverWidth) / 2;
        const coverOffsetY = textHeight + (targetHeight - coverHeight) / 2;

        if (isLandscape) {
          // LAPTOP: Draw blurred cover background, then contain on top
          
          // Draw blurred background
          ctx.save();
          ctx.filter = 'blur(20px) brightness(0.4)';
          // Flip background so it matches foreground
          ctx.translate(targetWidth, 0);
          ctx.scale(-1, 1);
          const mirroredCoverOffsetX = targetWidth - coverWidth - coverOffsetX;
          ctx.drawImage(video, mirroredCoverOffsetX, coverOffsetY, coverWidth, coverHeight);
          ctx.restore();

          // Calculate CONTAIN dimensions
          let containWidth, containHeight;
          if (vRatio > cRatio) {
            containWidth = targetWidth;
            containHeight = targetWidth / vRatio;
          } else {
            containHeight = targetHeight;
            containWidth = targetHeight * vRatio;
          }
          
          const containOffsetX = (targetWidth - containWidth) / 2;
          const containOffsetY = textHeight + (targetHeight - containHeight) / 2;
          
          // Draw un-cropped video in foreground
          ctx.translate(targetWidth, 0);
          ctx.scale(-1, 1);
          const mirroredContainOffsetX = targetWidth - containWidth - containOffsetX;
          ctx.drawImage(video, mirroredContainOffsetX, containOffsetY, containWidth, containHeight);
        } else {
          // MOBILE: Standard Cover
          ctx.translate(targetWidth, 0);
          ctx.scale(-1, 1);
          const mirroredCoverOffsetX = targetWidth - coverWidth - coverOffsetX;
          ctx.drawImage(video, mirroredCoverOffsetX, coverOffsetY, coverWidth, coverHeight);
        }
        
        ctx.restore();
      }

      this.animationFrameId = requestAnimationFrame(draw);
    };
    draw();
  }

  private stopCanvasLoop() {
    if (this.animationFrameId !== null) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = null;
    }
  }

  private stopCamera() {
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach(track => track.stop());
      this.mediaStream = null;
    }
  }

  startSpeechRecognition() {
    if (this.isTongueTwister()) {
      const baseWords = this.tongueTwisterText().toLowerCase().replace(/[^\w\s']/g, '').split(/\s+/).filter(w => w);
      this.expectedWords = [...baseWords, ...baseWords, ...baseWords, ...baseWords];
    } else {
      this.expectedWords = this.scriptText().toLowerCase().replace(/[^\w\s']/g, '').split(/\s+/).filter(w => w);
    }
    this.maxSpeechScore.set(this.expectedWords.length);
    this.speechScore.set(0);
    this.lastFinalScore = 0;
    this.lastFinalScriptIndex = 0;

    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognition) {
      console.warn('Speech Recognition not supported');
      return;
    }

    if (this.recognition) {
        try { this.recognition.stop(); } catch(e) {}
    }

    this.recognition = new SpeechRecognition();
    this.recognition.continuous = true;
    this.recognition.interimResults = true;
    this.recognition.lang = 'en-US';

    this.recognition.onresult = (event: any) => {
        let currentInterimScore = 0;
        let currentInterimScriptIdx = this.lastFinalScriptIndex;
        let currentInterimTranscript = '';

        for (let i = event.resultIndex; i < event.results.length; ++i) {
            const transcript = event.results[i][0].transcript;
            const spoken = transcript.toLowerCase().replace(/[^\w\s']/g, '').split(/\s+/).filter((w: string) => w);
            
            let matchCount = 0;
            let pIdx = currentInterimScriptIdx;
            
            for (const word of spoken) {
                // look ahead
                for (let j = pIdx; j < Math.min(pIdx + 15, this.expectedWords.length); j++) {
                    if (this.expectedWords[j] === word) {
                        matchCount++;
                        pIdx = j + 1;
                        break;
                    }
                }
            }

            if (event.results[i].isFinal) {
                this.lastFinalScore += matchCount;
                this.lastFinalScriptIndex = pIdx;
                currentInterimScriptIdx = pIdx;
            } else {
                currentInterimScore += matchCount;
                currentInterimTranscript += transcript;
            }
        }
        
        this.liveTranscript.set(currentInterimTranscript);
        const transcriptLower = currentInterimTranscript.toLowerCase();
        
        // Voice Command: elegant stop with "video recording stop"
        if (transcriptLower.includes('video recording stop') || 
            transcriptLower.includes('recording stop') || 
            transcriptLower.includes('stop recording') ||
            transcriptLower.includes('stop the recording')) {
            if (!this.hasScriptEnded) {
                this.hasScriptEnded = true;
                this.stopTake();
            }
        }

        const total = this.lastFinalScore + currentInterimScore;
        const finalCalculatedScore = Math.min(total, this.maxSpeechScore());
        this.speechScore.set(finalCalculatedScore);
    };

    this.recognition.onend = () => {
        if (this.recordingState() === 'recording') {
            try { this.recognition.start(); } catch(e) {}
        }
    };

    try {
        this.recognition.start();
    } catch(e) {
        console.error('Failed to start speech recognition', e);
    }
  }

  stopSpeechRecognition() {
      if (this.recognition) {
          this.recognition.onend = null;
          try { this.recognition.stop(); } catch(e) {}
          this.recognition = null;
      }
  }
}
