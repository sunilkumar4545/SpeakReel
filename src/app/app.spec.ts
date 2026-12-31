import { TestBed } from '@angular/core/testing';
import { App } from './app';

describe('App', () => {
  beforeEach(async () => {
    localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [App],
    }).compileComponents();
  });

  it('should create the app', () => {
    const fixture = TestBed.createComponent(App);
    expect(fixture.componentInstance).toBeTruthy();
  });

  it('should render SpeakReel branding', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    await fixture.whenStable();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('h1')?.textContent).toContain('SpeakReel');
  });

  it('should toggle light and dark themes', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    app.toggleTheme();
    const toggled = app.theme();
    expect(document.documentElement.getAttribute('data-theme')).toBe(toggled);
    app.toggleTheme();
    expect(app.theme()).not.toBe(toggled);
  });

  it('should filter tongue twisters by difficulty without overwriting scriptText', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    const originalScript = app.scriptText();

    app.setDifficulty('Hard');
    expect(app.selectedTwister().difficulty).toBe('Hard');
    expect(app.filteredTwisters().every((item) => item.difficulty === 'Hard')).toBe(true);
    expect(app.scriptText()).toBe(originalScript);
  });

  it('should format sentences with splitIntoLines and apply templates', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    app.onScriptChange('First line. Second line! Third line?');
    app.splitIntoLines();
    expect(app.scriptText()).toBe('First line.\n\nSecond line!\n\nThird line?');

    app.applyTemplate('pitch');
    expect(app.scriptText().length).toBeGreaterThan(20);
    expect(app.sentenceCount()).toBeGreaterThanOrEqual(3);
  });

  it('should persist teleprompter layout and alignment settings', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    app.setCameraLayout('overlay');
    app.setTextAlign('left');
    app.setCountdownDuration(0);
    expect(app.cameraLayout()).toBe('overlay');
    expect(app.textAlign()).toBe('left');
    expect(app.countdownDuration()).toBe(0);
    expect(localStorage.getItem('speakreel-settings')).toContain('"overlay"');
  });

  it('should compute word count and read time', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    app.onScriptChange('One two three four five');
    expect(app.wordCount()).toBe(5);
    expect(app.estimatedReadTime()).toBe('~5s');
  });

  it('should compare original script against spoken transcript with word-level diff', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;

    const result = app.computeWordDiff(
      "Hi Vikram, I\u2019d like to introduce our team.",
      "Hi Vikram, I'd love to introduce team."
    );

    expect(result.matched).toBe(6);
    expect(result.missed).toBe(2); // "like", "our"
    expect(result.extra).toBe(1); // "love"
    expect(result.originalTokens.find((t) => t.word === 'our')?.status).toBe('missed');
    expect(result.spokenTokens.find((t) => t.word === 'love')?.status).toBe('extra');
  });

  it('should preserve captured interim transcript across double finalize calls', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance as any;

    app.committedSegments = ['I live on a small street'];
    app.sessionFinals = ['near the river'];
    app.sessionInterim = 'on the corner there is a bakery';
    app.finalizeTranscript();
    expect(app.recordedTranscript()).toBe(
      'I live on a small street near the river on the corner there is a bakery'
    );

    // Simulate mediaRecorder.onstop firing after stopTake already finalized
    app.finalizeTranscript();
    expect(app.recordedTranscript()).toBe(
      'I live on a small street near the river on the corner there is a bakery'
    );
  });

  it('should persist speech recognition language selection', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    app.setSpeechLang('en-US');
    expect(app.speechLang()).toBe('en-US');
    expect(localStorage.getItem('speakreel-settings')).toContain('"en-US"');
  });
});
