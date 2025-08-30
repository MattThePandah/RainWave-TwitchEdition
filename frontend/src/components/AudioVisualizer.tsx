import React, { useEffect, useRef } from 'react';

interface AudioVisualizerProps {
  audioElement: HTMLAudioElement;
  type: 'spectrum' | 'waveform' | 'none';
  accentColor?: string;
  // Optional normalization and fade settings (handled via WebAudio chain)
  normalize?: boolean; // enable dynamics compressor
  startedAt?: number; // server startedAt
  durationMs?: number | null; // track duration
  serverSkewMs?: number; // client-server skew
  fadeInMs?: number;
  fadeOutMs?: number;
}

export const AudioVisualizer: React.FC<AudioVisualizerProps> = ({ 
  audioElement, 
  type, 
  accentColor = '#6c8cff',
  normalize = true,
  startedAt,
  durationMs,
  serverSkewMs = 0,
  fadeInMs = 600,
  fadeOutMs = 1500,
}) => {
  // If neither visualization nor normalization is needed, do nothing
  const bypass = type === 'none' && !normalize;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const animationRef = useRef<number>();
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const sourceRef = useRef<MediaElementAudioSourceNode | null>(null);
  const compressorRef = useRef<DynamicsCompressorNode | null>(null);
  const gainRef = useRef<GainNode | null>(null);
  const lastFadeAppliedRef = useRef<number>(0);
  const chainConnectedRef = useRef<boolean>(false);
  const lastDebugSentRef = useRef<number>(0);

  const emitDebug = (extra: any = {}) => {
    try {
      const detail = {
        component: 'AudioVisualizer',
        contextState: audioContextRef.current?.state || 'none',
        hasSource: !!sourceRef.current,
        hasAnalyser: !!analyserRef.current,
        hasCompressor: !!compressorRef.current,
        hasGain: !!gainRef.current,
        chainConnected: chainConnectedRef.current,
        normalize,
        gain: gainRef.current?.gain?.value ?? null,
        time: Date.now(),
        ...extra,
      };
      document.dispatchEvent(new CustomEvent('rw-audio-debug', { detail }));
    } catch {}
  };

  useEffect(() => {
    if (bypass) return;
    const canvas = canvasRef.current;
    if (!canvas || !audioElement) return;

    const setupAudioContext = async () => {
      try {
        // Create audio context if it doesn't exist
        if (!audioContextRef.current) {
          audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
        }

        const audioContext = audioContextRef.current;
        
        // Resume audio context if suspended
        if (audioContext.state === 'suspended') {
          await audioContext.resume();
        }

        // Create analyser if it doesn't exist
        if (!analyserRef.current) {
          analyserRef.current = audioContext.createAnalyser();
          analyserRef.current.fftSize = type === 'waveform' ? 2048 : 1024;
          analyserRef.current.smoothingTimeConstant = 0.8;
        }

        // Create source and connect if it doesn't exist
        if (!sourceRef.current) {
          sourceRef.current = audioContext.createMediaElementSource(audioElement);

          // Build processing chain: source -> (optional compressor) -> gain -> analyser
          let lastNode: AudioNode = sourceRef.current;
          if (normalize) {
            if (!compressorRef.current) {
              compressorRef.current = audioContext.createDynamicsCompressor();
              compressorRef.current.threshold.value = -18;
              compressorRef.current.knee.value = 30;
              compressorRef.current.ratio.value = 12;
              compressorRef.current.attack.value = 0.003;
              compressorRef.current.release.value = 0.25;
            }
            lastNode.connect(compressorRef.current);
            lastNode = compressorRef.current;
          }

          if (!gainRef.current) {
            gainRef.current = audioContext.createGain();
            gainRef.current.gain.value = 1.0;
          }
          lastNode.connect(gainRef.current);

          // Connect only to analyser (no destination). We keep element audio path active for reliable output in OBS.
          let chainReady = false;
          try {
            if (type !== 'none') {
              gainRef.current.connect(analyserRef.current);
            }
          } catch {}

          chainConnectedRef.current = chainReady;

          // Dynamically mute/unmute element based on context state
          const updateMute = () => {
            try {
              // We never mute the element; audio always comes from media element for compatibility
              audioElement.muted = false;
              emitDebug({ muted: audioElement.muted });
            } catch {}
          };
          updateMute();
          audioContext.onstatechange = () => { updateMute(); emitDebug({ on: 'statechange' }); };
        }

        startVisualization();
        emitDebug({ on: 'setup-complete' });
      } catch (error) {
        console.warn('Audio visualization setup failed:', error);
        emitDebug({ error: String(error) });
      }
    };

    const startVisualization = () => {
      const canvas = canvasRef.current!;
      const ctx = canvas.getContext('2d')!;
      const analyser = analyserRef.current!;

      // Set canvas size with device pixel ratio for crisp rendering
      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      canvas.width = rect.width * dpr;
      canvas.height = rect.height * dpr;
      ctx.scale(dpr, dpr);

      const bufferLength = analyser.frequencyBinCount;
      const dataArray = new Uint8Array(bufferLength);

      const draw = () => {
        animationRef.current = requestAnimationFrame(draw);
        
        const width = rect.width;
        const height = rect.height;
        
        ctx.clearRect(0, 0, width, height);

        // Handle fade-in/out via gain node based on server time
        if (gainRef.current && startedAt && durationMs) {
          const serverNow = Date.now() - serverSkewMs;
          const elapsed = serverNow - startedAt;
          const remaining = durationMs - elapsed;
          let targetGain = 1.0;
          if (elapsed <= fadeInMs) {
            targetGain = Math.max(0, Math.min(1, elapsed / fadeInMs));
          }
          if (remaining <= fadeOutMs) {
            const outRatio = Math.max(0, Math.min(1, remaining / fadeOutMs));
            targetGain = Math.min(targetGain, outRatio);
          }
          // Smooth small changes
          const current = gainRef.current.gain.value;
          const next = current * 0.8 + targetGain * 0.2;
          if (Math.abs(next - current) > 0.005) {
            gainRef.current.gain.value = next;
          }
        }

        if (type === 'spectrum') {
          analyser.getByteFrequencyData(dataArray);
          drawSpectrum(ctx, dataArray, width, height, accentColor);
        } else if (type === 'waveform') {
          analyser.getByteTimeDomainData(dataArray);
          drawWaveform(ctx, dataArray, width, height, accentColor);
        } else {
          // none: no drawing, keep audio chain active
        }

        // Simple AGC: adjust media element volume based on RMS when normalize is enabled.
        if (normalize) {
          try {
            // Use time-domain data for RMS if available; otherwise estimate from frequency data
            if (type !== 'waveform') {
              analyser.getByteTimeDomainData(dataArray);
            }
            let sumSq = 0;
            const len = dataArray.length;
            for (let i = 0; i < len; i += 4) { // subsample for performance
              const v = (dataArray[i] - 128) / 128; // -1..1
              sumSq += v * v;
            }
            const samples = Math.max(1, Math.floor(len / 4));
            const rms = Math.sqrt(sumSq / samples);

            // Target RMS level and thresholds (heuristic)
            const target = 0.15;
            const upper = 0.24;
            const lower = 0.08;
            const vol = audioElement.volume;
            let next = vol;
            if (rms > upper) next = Math.max(0.2, vol - 0.02);
            else if (rms < lower) next = Math.min(1.0, vol + 0.02);
            else {
              // drift toward target softly
              if (rms > target && vol > 0.5) next = vol - 0.005;
              else if (rms < target && vol < 0.9) next = vol + 0.005;
            }
            if (Math.abs(next - vol) > 0.001) {
              audioElement.volume = next;
            }
          } catch {}
        }

        // throttle debug to ~1s
        const now = Date.now();
        if (now - (lastDebugSentRef.current || 0) > 1000) {
          lastDebugSentRef.current = now;
          emitDebug();
        }
      };

      draw();
    };

    // Wait for audio to be ready
    if (audioElement.readyState >= 2) {
      setupAudioContext();
    } else {
      audioElement.addEventListener('canplay', setupAudioContext, { once: true });
    }

    return () => {
      if (animationRef.current) {
        cancelAnimationFrame(animationRef.current);
      }
    };
  }, [audioElement, type, accentColor, normalize, startedAt, durationMs, serverSkewMs, fadeInMs, fadeOutMs]);

  return (
    <div className="audio-visualizer" style={type === 'none' ? { height: 0, overflow: 'hidden' } : undefined}>
      <canvas 
        ref={canvasRef} 
        className="visualizer-canvas"
        style={type === 'none' ? { height: 0, width: '100%' } : undefined}
      />
    </div>
  );
};

function drawSpectrum(
  ctx: CanvasRenderingContext2D,
  dataArray: Uint8Array,
  width: number,
  height: number,
  color: string
) {
  // Clear canvas with subtle transparency
  ctx.clearRect(0, 0, width, height);
  
  const barCount = Math.min(256, Math.max(64, Math.floor(width / 2)));
  const step = Math.floor(dataArray.length / barCount);
  const barWidth = (width / barCount) * 0.8;
  const centerY = height / 2;

  for (let i = 0; i < barCount; i++) {
    const value = dataArray[i * step] / 255;
    
    // Enhanced bar height with more dynamic range
    const maxBarHeight = height * 0.45;
    const barHeight = Math.max(1, value * maxBarHeight);
    const x = i * (width / barCount);
    
    // Create multiple gradients for depth
    const gradient1 = ctx.createLinearGradient(0, centerY - barHeight, 0, centerY + barHeight);
    gradient1.addColorStop(0, color + 'CC'); // More opaque
    gradient1.addColorStop(0.5, color + 'FF'); // Full opacity in center
    gradient1.addColorStop(1, color + 'CC'); // More opaque
    
    // Main bars (center-out)
    ctx.fillStyle = gradient1;
    ctx.fillRect(x, centerY - barHeight, barWidth, barHeight * 2);
    
    // Add glow effect
    if (value > 0.1) {
      ctx.shadowBlur = 8;
      ctx.shadowColor = color;
      ctx.fillRect(x, centerY - barHeight, barWidth, barHeight * 2);
      ctx.shadowBlur = 0;
    }
    
    // Add high-frequency sparkles for higher values
    if (value > 0.6) {
      ctx.fillStyle = color + 'FF';
      const sparkleHeight = value * height * 0.1;
      ctx.fillRect(x + barWidth/4, centerY - barHeight - sparkleHeight, barWidth/2, sparkleHeight);
      ctx.fillRect(x + barWidth/4, centerY + barHeight, barWidth/2, sparkleHeight);
    }
  }
}

function drawWaveform(
  ctx: CanvasRenderingContext2D,
  dataArray: Uint8Array,
  width: number,
  height: number,
  color: string
) {
  ctx.clearRect(0, 0, width, height);
  
  // Draw multiple waveform layers for depth
  const layers = [
    { opacity: 'FF', lineWidth: 3, offset: 0 },
    { opacity: 'AA', lineWidth: 6, offset: 0 },
    { opacity: '55', lineWidth: 12, offset: 0 }
  ];
  
  layers.forEach((layer, layerIndex) => {
    ctx.strokeStyle = color + layer.opacity;
    ctx.lineWidth = layer.lineWidth;
    ctx.shadowBlur = layerIndex * 4;
    ctx.shadowColor = color;
    ctx.beginPath();

    const sliceWidth = width / (dataArray.length / 2); // Sample less for smoother curves
    let x = 0;

    for (let i = 0; i < dataArray.length; i += 2) {
      const v = dataArray[i] / 128.0;
      const y = ((v - 1) * height) / 2 + height / 2;

      if (i === 0) {
        ctx.moveTo(x, y);
      } else {
        ctx.lineTo(x, y);
      }

      x += sliceWidth;
    }

    ctx.stroke();
  });
  
  ctx.shadowBlur = 0;
}
