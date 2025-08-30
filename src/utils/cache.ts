import logger from './logger';

export interface CacheItem<T> {
  value: T;
  timestamp: number;
  ttl?: number;
}

export class MemoryCache<T> {
  private cache: Map<string, CacheItem<T>> = new Map();
  private cleanupInterval: NodeJS.Timeout | null = null;

  constructor(private defaultTtl: number = 300000) { // 5 minutes default
    // Run cleanup every minute
    this.cleanupInterval = setInterval(() => {
      this.cleanup();
    }, 60000);
  }

  set(key: string, value: T, ttl?: number): void {
    const item: CacheItem<T> = {
      value,
      timestamp: Date.now(),
      ttl: ttl || this.defaultTtl
    };
    
    this.cache.set(key, item);
    logger.debug(`Cache set: ${key} (TTL: ${item.ttl}ms)`);
  }

  get(key: string): T | null {
    const item = this.cache.get(key);
    
    if (!item) return null;

    const now = Date.now();
    const expired = item.ttl && (now - item.timestamp) > item.ttl;
    
    if (expired) {
      this.cache.delete(key);
      logger.debug(`Cache expired: ${key}`);
      return null;
    }

    logger.debug(`Cache hit: ${key}`);
    return item.value;
  }

  has(key: string): boolean {
    return this.get(key) !== null;
  }

  delete(key: string): boolean {
    const result = this.cache.delete(key);
    if (result) {
      logger.debug(`Cache deleted: ${key}`);
    }
    return result;
  }

  clear(): void {
    const size = this.cache.size;
    this.cache.clear();
    if (size > 0) {
      logger.info(`Cache cleared: ${size} items removed`);
    } else {
      logger.debug('Cache cleared: cache already empty');
    }
  }

  size(): number {
    return this.cache.size;
  }

  private cleanup(): void {
    const now = Date.now();
    let cleanedCount = 0;

    for (const [key, item] of this.cache.entries()) {
      if (item.ttl && (now - item.timestamp) > item.ttl) {
        this.cache.delete(key);
        cleanedCount++;
      }
    }

    if (cleanedCount > 0) {
      logger.debug(`Cache cleanup: removed ${cleanedCount} expired items`);
    }
  }

  getStats(): { size: number; hitRate?: number } {
    return {
      size: this.cache.size
    };
  }

  destroy(): void {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = null;
    }
    this.clear();
    logger.info('Cache destroyed');
  }
}
