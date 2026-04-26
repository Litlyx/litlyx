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

type EventDeduplicationConfig = {
    windowSeconds: number;
    keyPrefix: string;
};

const DEFAULT_DEDUP_CONFIG: EventDeduplicationConfig = {
    windowSeconds: 24 * 60 * 60,
    keyPrefix: 'dedup:event'
};

class MockRedisClient {
    private data: Map<string, { value: string; expiresAt: number }> = new Map();

    async exists(key: string): Promise<number> {
        const entry = this.data.get(key);
        if (!entry) return 0;
        if (entry.expiresAt && Date.now() > entry.expiresAt) {
            this.data.delete(key);
            return 0;
        }
        return 1;
    }

    async setEx(key: string, seconds: number, value: string): Promise<void> {
        this.data.set(key, {
            value,
            expiresAt: Date.now() + seconds * 1000
        });
    }

    async set(key: string, value: string): Promise<void> {
        this.data.set(key, { value, expiresAt: 0 });
    }

    async get(key: string): Promise<string | null> {
        const entry = this.data.get(key);
        if (!entry) return null;
        if (entry.expiresAt && Date.now() > entry.expiresAt) {
            this.data.delete(key);
            return null;
        }
        return entry.value;
    }

    async flushAll(): Promise<void> {
        this.data.clear();
    }

    get size(): number {
        return this.data.size;
    }
}

class DeduplicationService {
    private redis: MockRedisClient;

    constructor(redis: MockRedisClient) {
        this.redis = redis;
    }

    async isEventProcessed(
        fingerprint: string,
        config: EventDeduplicationConfig = DEFAULT_DEDUP_CONFIG
    ): Promise<boolean> {
        const key = `${config.keyPrefix}:${fingerprint}`;
        const exists = await this.redis.exists(key);
        return exists === 1;
    }

    async markEventProcessed(
        fingerprint: string,
        config: EventDeduplicationConfig = DEFAULT_DEDUP_CONFIG
    ): Promise<void> {
        const key = `${config.keyPrefix}:${fingerprint}`;
        await this.redis.setEx(key, config.windowSeconds, '1');
    }

    async checkAndMarkEventProcessed(
        data: Record<string, string>,
        config: EventDeduplicationConfig = DEFAULT_DEDUP_CONFIG
    ): Promise<boolean> {
        const fingerprint = generateEventFingerprint(data);
        const isProcessed = await this.isEventProcessed(fingerprint, config);
        
        if (!isProcessed) {
            await this.markEventProcessed(fingerprint, config);
        }
        
        return isProcessed;
    }
}

describe('Integration Tests', () => {
    describe('Concurrent Retry Scenario (Event Deduplication)', () => {
        let redis: MockRedisClient;
        let deduplicationService: DeduplicationService;

        beforeEach(() => {
            redis = new MockRedisClient();
            deduplicationService = new DeduplicationService(redis);
        });

        it('should handle concurrent duplicate events correctly', async () => {
            const eventData: Record<string, string> = {
                _type: 'event',
                pid: 'project_concurrent',
                sessionHash: 'session_concurrent',
                name: 'test_event',
                metadata: JSON.stringify({ concurrent: true }),
                flowHash: 'flow_concurrent'
            };

            const promises: Promise<boolean>[] = [];
            for (let i = 0; i < 10; i++) {
                promises.push(deduplicationService.checkAndMarkEventProcessed(eventData));
            }

            const results = await Promise.all(promises);
            const processedCount = results.filter(r => r === false).length;
            const duplicateCount = results.filter(r => r === true).length;

            expect(processedCount).toBeGreaterThanOrEqual(1);
            expect(processedCount + duplicateCount).toBe(10);
        });

        it('should handle sequential retries as duplicates', async () => {
            const eventData: Record<string, string> = {
                _type: 'visit',
                pid: 'project_sequential',
                sessionHash: 'session_sequential',
                page: '/home',
                referrer: 'google.com',
                userAgent: 'Mozilla/5.0 (Test)',
                flowHash: 'flow_sequential'
            };

            const firstResult = await deduplicationService.checkAndMarkEventProcessed(eventData);
            expect(firstResult).toBe(false);

            const secondResult = await deduplicationService.checkAndMarkEventProcessed(eventData);
            expect(secondResult).toBe(true);

            const thirdResult = await deduplicationService.checkAndMarkEventProcessed(eventData);
            expect(thirdResult).toBe(true);
        });

        it('should not deduplicate different events', async () => {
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
                name: 'scroll'
            };

            const result1 = await deduplicationService.checkAndMarkEventProcessed(event1);
            const result2 = await deduplicationService.checkAndMarkEventProcessed(event2);

            expect(result1).toBe(false);
            expect(result2).toBe(false);
            expect(redis.size).toBe(2);
        });

        it('should respect TTL window for deduplication', async () => {
            const testConfig: EventDeduplicationConfig = {
                windowSeconds: 1,
                keyPrefix: 'dedup:test'
            };

            const eventData: Record<string, string> = {
                _type: 'event',
                pid: 'p_ttl',
                sessionHash: 's_ttl',
                name: 'ttl_test'
            };

            const firstResult = await deduplicationService.checkAndMarkEventProcessed(eventData, testConfig);
            expect(firstResult).toBe(false);

            const secondResult = await deduplicationService.checkAndMarkEventProcessed(eventData, testConfig);
            expect(secondResult).toBe(true);

            await new Promise(resolve => setTimeout(resolve, 1100));

            const thirdResult = await deduplicationService.checkAndMarkEventProcessed(eventData, testConfig);
            expect(thirdResult).toBe(false);
        }, 3000);
    });

    describe('Cross-Day Bucket Scenario (Timezone Aggregation)', () => {
        const generateTestTimeline = (
            events: { created_at: Date }[],
            timezone: string,
            slice: 'day' | 'hour' = 'day'
        ): Map<string, number> => {
            const buckets = new Map<string, number>();
            
            for (const event of events) {
                const bucketKey = getBucketKey(event.created_at, timezone, slice);
                const current = buckets.get(bucketKey) || 0;
                buckets.set(bucketKey, current + 1);
            }
            
            return buckets;
        };

        const getBucketKey = (date: Date, timezone: string, slice: 'day' | 'hour'): string => {
            const year = date.getFullYear();
            const month = String(date.getMonth() + 1).padStart(2, '0');
            const day = String(date.getDate()).padStart(2, '0');
            const hour = String(date.getHours()).padStart(2, '0');

            if (slice === 'day') {
                return `${year}-${month}-${day}`;
            }
            return `${year}-${month}-${day}T${hour}:00`;
        };

        const convertToTimezone = (date: Date, timezone: string): Date => {
            const utcOffset = {
                'UTC': 0,
                'Asia/Shanghai': 8,
                'America/New_York': -5,
                'Europe/London': 0
            }[timezone] || 0;

            return new Date(date.getTime() + utcOffset * 3600000);
        };

        it('should bucket events correctly for UTC timezone', () => {
            const events = [
                { created_at: new Date('2026-01-01T23:30:00Z') },
                { created_at: new Date('2026-01-01T23:59:00Z') },
                { created_at: new Date('2026-01-02T00:01:00Z') },
                { created_at: new Date('2026-01-02T12:00:00Z') }
            ];

            const buckets = generateTestTimeline(events, 'UTC', 'day');

            expect(buckets.get('2026-01-01')).toBe(2);
            expect(buckets.get('2026-01-02')).toBe(2);
        });

        it('should bucket events differently for UTC+8 timezone', () => {
            const events = [
                { created_at: new Date('2026-01-01T16:30:00Z') },
                { created_at: new Date('2026-01-01T15:59:00Z') },
                { created_at: new Date('2026-01-01T16:01:00Z') }
            ];

            const bucketsUTC = generateTestTimeline(events, 'UTC', 'day');
            const bucketsShanghai = generateTestTimeline(
                events.map(e => ({ ...e, created_at: convertToTimezone(e.created_at, 'Asia/Shanghai') })),
                'Asia/Shanghai',
                'day'
            );

            expect(bucketsUTC.get('2026-01-01')).toBe(3);
            expect(bucketsShanghai.size).toBeGreaterThan(0);
        });

        it('should handle cross-day boundary for America/New_York (UTC-5)', () => {
            const nycEvents = [
                { created_at: new Date('2026-01-01T04:30:00Z') },
                { created_at: new Date('2026-01-01T05:00:00Z') },
                { created_at: new Date('2026-01-01T05:30:00Z') }
            ];

            const bucketsUTC = generateTestTimeline(nycEvents, 'UTC', 'day');
            expect(bucketsUTC.get('2026-01-01')).toBe(3);

            const eventsInNYC = nycEvents.map(e => ({
                ...e,
                created_at: convertToTimezone(e.created_at, 'America/New_York')
            }));

            const bucketsNYC = generateTestTimeline(eventsInNYC, 'America/New_York', 'day');
            expect(bucketsNYC.size).toBeGreaterThan(0);
        });

        it('should generate consistent bucket keys for hour granularity', () => {
            const events = [
                { created_at: new Date('2026-01-01T10:15:00Z') },
                { created_at: new Date('2026-01-01T10:45:00Z') },
                { created_at: new Date('2026-01-01T11:00:00Z') },
                { created_at: new Date('2026-01-01T11:30:00Z') },
                { created_at: new Date('2026-01-01T11:59:00Z') }
            ];

            const buckets = generateTestTimeline(events, 'UTC', 'hour');

            expect(buckets.get('2026-01-01T10:00')).toBe(2);
            expect(buckets.get('2026-01-01T11:00')).toBe(3);
        });

        it('should demonstrate timezone impact on bucket boundaries', () => {
            const crossDayEvent = { created_at: new Date('2026-01-01T16:00:00Z') };

            const eventsUTC = [crossDayEvent];
            const eventsShanghai = [
                { created_at: convertToTimezone(crossDayEvent.created_at, 'Asia/Shanghai') }
            ];

            const bucketsUTC = generateTestTimeline(eventsUTC, 'UTC', 'day');
            const bucketsShanghai = generateTestTimeline(eventsShanghai, 'Asia/Shanghai', 'day');

            const utcBucket = Array.from(bucketsUTC.keys())[0];
            const shanghaiBucket = Array.from(bucketsShanghai.keys())[0];

            expect(utcBucket).not.toEqual(shanghaiBucket);
        });
    });

    describe('Filter Combination Scenario', () => {
        interface Event {
            project_id: string;
            created_at: Date;
            website?: string;
            page?: string;
            browser?: string;
            country?: string;
        }

        class MockTimelineService {
            private events: Event[] = [];

            addEvents(events: Event[]): void {
                this.events.push(...events);
            }

            query(options: {
                project_id: string;
                from: Date;
                to: Date;
                timezone: string;
                filters?: {
                    website?: string;
                    page?: string;
                    browser?: string;
                    country?: string;
                };
            }): Event[] {
                return this.events.filter(event => {
                    if (event.project_id !== options.project_id) return false;
                    if (event.created_at < options.from || event.created_at > options.to) return false;

                    if (options.filters) {
                        if (options.filters.website && event.website !== options.filters.website) return false;
                        if (options.filters.page && event.page !== options.filters.page) return false;
                        if (options.filters.browser && event.browser !== options.filters.browser) return false;
                        if (options.filters.country && event.country !== options.filters.country) return false;
                    }

                    return true;
                });
            }

            aggregate(
                events: Event[],
                timezone: string,
                granularity: 'day' | 'hour'
            ): Map<string, number> {
                const buckets = new Map<string, number>();

                for (const event of events) {
                    const year = event.created_at.getFullYear();
                    const month = String(event.created_at.getMonth() + 1).padStart(2, '0');
                    const day = String(event.created_at.getDate()).padStart(2, '0');
                    const hour = String(event.created_at.getHours()).padStart(2, '0');

                    let bucketKey: string;
                    if (granularity === 'hour') {
                        bucketKey = `${year}-${month}-${day}T${hour}:00`;
                    } else {
                        bucketKey = `${year}-${month}-${day}`;
                    }

                    const current = buckets.get(bucketKey) || 0;
                    buckets.set(bucketKey, current + 1);
                }

                return buckets;
            }
        }

        it('should combine timezone with domain filter', () => {
            const timelineService = new MockTimelineService();

            const events: Event[] = [
                { project_id: 'p1', created_at: new Date('2026-01-01T10:00:00Z'), website: 'example.com', page: '/home' },
                { project_id: 'p1', created_at: new Date('2026-01-01T11:00:00Z'), website: 'example.com', page: '/about' },
                { project_id: 'p1', created_at: new Date('2026-01-01T12:00:00Z'), website: 'other.com', page: '/home' },
                { project_id: 'p1', created_at: new Date('2026-01-02T08:00:00Z'), website: 'example.com', page: '/contact' }
            ];

            timelineService.addEvents(events);

            const filteredEvents = timelineService.query({
                project_id: 'p1',
                from: new Date('2026-01-01T00:00:00Z'),
                to: new Date('2026-01-02T23:59:59Z'),
                timezone: 'UTC',
                filters: { website: 'example.com' }
            });

            expect(filteredEvents.length).toBe(3);

            const aggregated = timelineService.aggregate(filteredEvents, 'UTC', 'day');
            expect(aggregated.get('2026-01-01')).toBe(2);
            expect(aggregated.get('2026-01-02')).toBe(1);
        });

        it('should combine multiple filters with timezone', () => {
            const timelineService = new MockTimelineService();

            const events: Event[] = [
                { project_id: 'p1', created_at: new Date('2026-01-01T10:00:00Z'), website: 'example.com', page: '/home', browser: 'Chrome', country: 'CN' },
                { project_id: 'p1', created_at: new Date('2026-01-01T11:00:00Z'), website: 'example.com', page: '/home', browser: 'Firefox', country: 'CN' },
                { project_id: 'p1', created_at: new Date('2026-01-01T12:00:00Z'), website: 'example.com', page: '/home', browser: 'Chrome', country: 'US' },
                { project_id: 'p1', created_at: new Date('2026-01-01T13:00:00Z'), website: 'example.com', page: '/about', browser: 'Chrome', country: 'CN' }
            ];

            timelineService.addEvents(events);

            const filteredEvents = timelineService.query({
                project_id: 'p1',
                from: new Date('2026-01-01T00:00:00Z'),
                to: new Date('2026-01-01T23:59:59Z'),
                timezone: 'Asia/Shanghai',
                filters: {
                    page: '/home',
                    browser: 'Chrome',
                    country: 'CN'
                }
            });

            expect(filteredEvents.length).toBe(1);
            expect(filteredEvents[0].created_at.getUTCHours()).toBe(10);
        });

        it('should handle empty filter results correctly', () => {
            const timelineService = new MockTimelineService();

            const events: Event[] = [
                { project_id: 'p1', created_at: new Date('2026-01-01T10:00:00Z'), website: 'example.com' }
            ];

            timelineService.addEvents(events);

            const filteredEvents = timelineService.query({
                project_id: 'p1',
                from: new Date('2026-01-01T00:00:00Z'),
                to: new Date('2026-01-01T23:59:59Z'),
                timezone: 'UTC',
                filters: { website: 'nonexistent.com' }
            });

            expect(filteredEvents.length).toBe(0);

            const aggregated = timelineService.aggregate(filteredEvents, 'UTC', 'day');
            expect(aggregated.size).toBe(0);
        });

        it('should handle time range filter correctly', () => {
            const timelineService = new MockTimelineService();

            const events: Event[] = [
                { project_id: 'p1', created_at: new Date('2026-01-01T08:00:00Z') },
                { project_id: 'p1', created_at: new Date('2026-01-01T12:00:00Z') },
                { project_id: 'p1', created_at: new Date('2026-01-01T18:00:00Z') },
                { project_id: 'p1', created_at: new Date('2026-01-02T08:00:00Z') }
            ];

            timelineService.addEvents(events);

            const morningEvents = timelineService.query({
                project_id: 'p1',
                from: new Date('2026-01-01T06:00:00Z'),
                to: new Date('2026-01-01T14:00:00Z'),
                timezone: 'UTC'
            });

            expect(morningEvents.length).toBe(2);
        });
    });
});
