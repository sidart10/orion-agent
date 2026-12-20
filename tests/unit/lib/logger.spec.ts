import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

describe('logger', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  describe('in development mode', () => {
    beforeEach(() => {
      vi.stubEnv('NODE_ENV', 'development');
    });

    it('debug() calls console.log with [DEBUG] prefix', async () => {
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
      // Re-import to pick up env
      const { logger } = await import('@/lib/logger');
      logger.debug('test message', { extra: 1 });
      expect(spy).toHaveBeenCalledWith('[DEBUG] test message', { extra: 1 });
    });

    it('info() calls console.log with [INFO] prefix', async () => {
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const { logger } = await import('@/lib/logger');
      logger.info('session created', 'abc-123');
      expect(spy).toHaveBeenCalledWith('[INFO] session created', 'abc-123');
    });

    it('warn() calls console.warn with [WARN] prefix', async () => {
      const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { logger } = await import('@/lib/logger');
      logger.warn('something suspicious');
      expect(spy).toHaveBeenCalledWith('[WARN] something suspicious');
    });

    it('error() calls console.error with [ERROR] prefix', async () => {
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { logger } = await import('@/lib/logger');
      logger.error('fatal failure', new Error('boom'));
      expect(spy).toHaveBeenCalledWith('[ERROR] fatal failure', new Error('boom'));
    });
  });

  describe('in production mode', () => {
    beforeEach(() => {
      vi.stubEnv('NODE_ENV', 'production');
    });

    it('debug() does NOT call console.log', async () => {
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const { logger } = await import('@/lib/logger');
      logger.debug('should be suppressed');
      expect(spy).not.toHaveBeenCalled();
    });

    it('info() does NOT call console.log', async () => {
      const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const { logger } = await import('@/lib/logger');
      logger.info('should be suppressed');
      expect(spy).not.toHaveBeenCalled();
    });

    it('warn() still calls console.warn (always active)', async () => {
      const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { logger } = await import('@/lib/logger');
      logger.warn('warning in prod');
      expect(spy).toHaveBeenCalledWith('[WARN] warning in prod');
    });

    it('error() still calls console.error (always active)', async () => {
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { logger } = await import('@/lib/logger');
      logger.error('error in prod');
      expect(spy).toHaveBeenCalledWith('[ERROR] error in prod');
    });
  });

  describe('module interface', () => {
    it('exports a logger object with debug, info, warn, error methods', async () => {
      const { logger } = await import('@/lib/logger');
      expect(typeof logger.debug).toBe('function');
      expect(typeof logger.info).toBe('function');
      expect(typeof logger.warn).toBe('function');
      expect(typeof logger.error).toBe('function');
    });
  });
});
