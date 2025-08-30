import { useState, useEffect, useRef, useCallback } from 'react';
import { WebSocketMessage, NowPlaying, Vote } from '../types/api';

export const useWebSocket = (url: string) => {
  const [nowPlaying, setNowPlaying] = useState<NowPlaying | null>(null);
  const [vote, setVote] = useState<Vote | null>(null);
  const [voteResult, setVoteResult] = useState<any>(null);
  const [isConnected, setIsConnected] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);
  const [serverSkewMs, setServerSkewMs] = useState<number>(0); // clientNow - serverNow
  const reconnectTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  const connect = useCallback(() => {
    try {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${protocol}//${window.location.host}/ws`;
      
      wsRef.current = new WebSocket(wsUrl);

      wsRef.current.onopen = () => {
        console.log('WebSocket connected');
        setIsConnected(true);
        if (reconnectTimeoutRef.current) {
          clearTimeout(reconnectTimeoutRef.current);
          reconnectTimeoutRef.current = null;
        }
      };

      wsRef.current.onmessage = (event) => {
        try {
          const message: WebSocketMessage = JSON.parse(event.data);
          if (typeof message.serverNow === 'number') {
            // Estimate clock skew (positive means client clock is ahead of server)
            const estimate = Date.now() - message.serverNow;
            // simple smoothing
            setServerSkewMs(prev => prev === 0 ? estimate : Math.round(prev * 0.7 + estimate * 0.3));
          }
          
          switch (message.type) {
            case 'hello':
              if (message.state?.nowPlaying) {
                setNowPlaying(message.state.nowPlaying);
              }
              if (message.vote) {
                setVote(message.vote);
              }
              break;
            
            case 'now_playing':
              if (message.nowPlaying) {
                setNowPlaying(message.nowPlaying);
              }
              break;

            case 'playback_status':
              if (typeof message.isPaused === 'boolean') {
                setIsPaused(message.isPaused);
              }
              if (message.nowPlaying) {
                setNowPlaying(message.nowPlaying);
              }
              break;
            
            case 'vote_started':
            case 'vote_updated':
              if (message.vote) {
                setVote(message.vote);
              }
              break;
            
            case 'vote_ended':
              if (message.result) {
                setVoteResult(message.result);
                // Clear result after 5 seconds
                setTimeout(() => setVoteResult(null), 5000);
              }
              setVote(null);
              break;
          }
        } catch (error) {
          console.error('Error parsing WebSocket message:', error);
        }
      };

      wsRef.current.onclose = () => {
        console.log('WebSocket disconnected');
        setIsConnected(false);
        
        // Attempt to reconnect after 3 seconds
        if (!reconnectTimeoutRef.current) {
          reconnectTimeoutRef.current = setTimeout(() => {
            console.log('Attempting to reconnect...');
            connect();
          }, 3000);
        }
      };

      wsRef.current.onerror = (error) => {
        console.error('WebSocket error:', error);
      };
    } catch (error) {
      console.error('Failed to create WebSocket connection:', error);
    }
  }, []);

  useEffect(() => {
    connect();

    return () => {
      if (reconnectTimeoutRef.current) {
        clearTimeout(reconnectTimeoutRef.current);
      }
      if (wsRef.current) {
        wsRef.current.close();
      }
    };
  }, [connect]);

  return {
    nowPlaying,
    vote,
    voteResult,
    isConnected,
    isPaused,
    serverSkewMs
  };
};
