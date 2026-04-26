import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const simpleHash = (str: string): string => {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
        const char = str.charCodeAt(i);
        hash = ((hash << 5) - hash) + char;
        hash = hash & hash;
    }
    return Math.abs(hash).toString(16);
};

const generateEventFingerprint = (data: Record<string, string>): string => {
    const eventType = data._type;
    let fingerprintComponents: string[] = [];

    switch (eventType) {
        case 'event':
            fingerprintComponents = [
                data.pid || '',
                data.sessionHash || '',
                data.name || '',
                data.metadata || '',
                data.flowHash || ''
            ];
            break;
        case 'visit':
            fingerprintComponents = [
                data.pid || '',
                data.sessionHash || '',
                data.page || '',
                data.referrer || '',
                data.userAgent || '',
                data.flowHash || ''
            ];
            break;
        case 'keep_alive':
            fingerprintComponents = [
                data.pid || '',
                data.sessionHash || '',
                data.instant || '',
                data.flowHash || ''
            ];
            break;
        default:
            fingerprintComponents = [
                data.pid || '',
                data.sessionHash || '',
                JSON.stringify(data)
            ];
    }

    const fingerprintString = fingerprintComponents.join('|');
    return simpleHash(fingerprintString);
};

describe('Event Deduplication', () => {
    describe('generateEventFingerprint', () => {
        it('should generate consistent fingerprint for same event data', () => {
            const eventData: Record<string, string> = {
                _type: 'event',
                pid: 'project123',
                sessionHash: 'session456',
                name: 'button_click',
                metadata: JSON.stringify({ position: 'top' }),
                flowHash: 'flow789'
            };

            const hash1 = generateEventFingerprint(eventData);
            const hash2 = generateEventFingerprint({ ...eventData });

            expect(hash1).toBe(hash2);
        });

        it('should generate different fingerprints for different events', () => {
            const event1: Record<string, string> = {
                _type: 'event',
                pid: 'project123',
                sessionHash: 'session456',
                name: 'button_click',
                metadata: '',
                flowHash: ''
            };

            const event2: Record<string, string> = {
                _type: 'event',
                pid: 'project123',
                sessionHash: 'session456',
                name: 'page_view',
                metadata: '',
                flowHash: ''
            };

            const hash1 = generateEventFingerprint(event1);
            const hash2 = generateEventFingerprint(event2);

            expect(hash1).not.toBe(hash2);
        });

        it('should handle event type correctly', () => {
            const eventData: Record<string, string> = {
                _type: 'event',
                pid: 'p1',
                sessionHash: 's1',
                name: 'test_event',
                metadata: '{}',
                flowHash: 'f1'
            };

            const hash = generateEventFingerprint(eventData);
            expect(typeof hash).toBe('string');
            expect(hash.length).toBeGreaterThan(0);
        });

        it('should handle visit type correctly', () => {
            const visitData: Record<string, string> = {
                _type: 'visit',
                pid: 'p1',
                sessionHash: 's1',
                page: '/home',
                referrer: 'google.com',
                userAgent: 'Mozilla/5.0',
                flowHash: 'f1'
            };

            const hash = generateEventFingerprint(visitData);
            expect(typeof hash).toBe('string');
            expect(hash.length).toBeGreaterThan(0);
        });

        it('should handle keep_alive type correctly', () => {
            const keepAliveData: Record<string, string> = {
                _type: 'keep_alive',
                pid: 'p1',
                sessionHash: 's1',
                instant: Date.now().toString(),
                flowHash: 'f1'
            };

            const hash = generateEventFingerprint(keepAliveData);
            expect(typeof hash).toBe('string');
            expect(hash.length).toBeGreaterThan(0);
        });

        it('should handle unknown type with default behavior', () => {
            const unknownData: Record<string, string> = {
                _type: 'unknown_type',
                pid: 'p1',
                sessionHash: 's1',
                customField: 'value'
            };

            const hash = generateEventFingerprint(unknownData);
            expect(typeof hash).toBe('string');
            expect(hash.length).toBeGreaterThan(0);
        });

        it('should handle missing optional fields gracefully', () => {
            const eventData: Record<string, string> = {
                _type: 'event',
                pid: 'p1'
            };

            const hash = generateEventFingerprint(eventData);
            expect(typeof hash).toBe('string');
            expect(hash.length).toBeGreaterThan(0);
        });
    });

    describe('Deduplication Logic', () => {
        const mockRedisData: Map<string, string> = new Map();

        const isEventProcessed = (
            fingerprint: string,
            keyPrefix: string = 'dedup:event'
        ): boolean => {
            const key = `${keyPrefix}:${fingerprint}`;
            return mockRedisData.has(key);
        };

        const markEventProcessed = (
            fingerprint: string,
            keyPrefix: string = 'dedup:event'
        ): void => {
            const key = `${keyPrefix}:${fingerprint}`;
            mockRedisData.set(key, '1');
        };

        const checkAndMarkEventProcessed = (
            data: Record<string, string>,
            keyPrefix: string = 'dedup:event'
        ): boolean => {
            const fingerprint = generateEventFingerprint(data);
            const isProcessed = isEventProcessed(fingerprint, keyPrefix);
            
            if (!isProcessed) {
                markEventProcessed(fingerprint, keyPrefix);
            }
            
            return isProcessed;
        };

        beforeEach(() => {
            mockRedisData.clear();
        });

        it('should return false for first occurrence', () => {
            const eventData: Record<string, string> = {
                _type: 'event',
                pid: 'p1',
                sessionHash: 's1',
                name: 'test'
            };

            const isDuplicate = checkAndMarkEventProcessed(eventData);
            expect(isDuplicate).toBe(false);
        });

        it('should return true for duplicate events', () => {
            const eventData: Record<string, string> = {
                _type: 'event',
                pid: 'p1',
                sessionHash: 's1',
                name: 'test'
            };

            checkAndMarkEventProcessed(eventData);
            const isDuplicate = checkAndMarkEventProcessed(eventData);
            expect(isDuplicate).toBe(true);
        });

        it('should differentiate between different events', () => {
            const event1: Record<string, string> = {
                _type: 'event',
                pid: 'p1',
                sessionHash: 's1',
                name: 'click'
            };

            const event2: Record<string, string> = {
                _type: 'event',
                pid: 'p1',
                sessionHash: 's1',
                name: 'submit'
            };

            const isDuplicate1 = checkAndMarkEventProcessed(event1);
            const isDuplicate2 = checkAndMarkEventProcessed(event2);
            expect(isDuplicate1).toBe(false);
            expect(isDuplicate2).toBe(false);
        });

        it('should use custom key prefix', () => {
            const eventData: Record<string, string> = {
                _type: 'event',
                pid: 'p1',
                sessionHash: 's1',
                name: 'test'
            };

            const fingerprint = generateEventFingerprint(eventData);
            checkAndMarkEventProcessed(eventData, 'custom:prefix');
            expect(mockRedisData.has(`custom:prefix:${fingerprint}`)).toBe(true);
        });
    });
});

export { generateEventFingerprint, simpleHash };
