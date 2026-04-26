import { describe, it, expect } from 'vitest';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc.js';
import timezone from 'dayjs/plugin/timezone.js';

dayjs.extend(utc);
dayjs.extend(timezone);

type Slice = 'hour' | 'day' | 'week' | 'month' | 'year';

const granularityMap: Record<Slice, string> = {
    hour: 'hour',
    day: 'day',
    month: 'month',
    week: 'week',
    year: 'year'
};

interface TimelineAggregationOptions {
    from: number;
    to: number;
    slice: Slice;
    timezone?: string;
    forced?: boolean;
    domain?: string;
}

function checkSliceValidity(from: number, to: number, slice: Slice, timezone: string = 'UTC'): [false, string] | [true, number] {
    const days = Math.abs(dayjs(to).tz(timezone).diff(dayjs(from).tz(timezone), 'day'));
    const sliceAvailabilityMap: Record<Slice, [number, number]> = {
        hour: [0, 3],
        day: [2, 31 * 2],
        week: [0, 0],
        month: [31 * 2, 365 * 4],
        year: [365, 365 * 20]
    };
    const [min, max] = sliceAvailabilityMap[slice];
    if (days < min) return [false, 'date gap too small for this slice'];
    if (days > max) return [false, 'date gap too big for this slice'];
    return [true, days];
}

function prepareTimelineAggregation(options: TimelineAggregationOptions) {
    const granularity = granularityMap[options.slice];
    if (!granularity) throw new Error('slice not correct');

    if (!options.forced) {
        const [sliceValid, errorOrDays] = checkSliceValidity(options.from, options.to, options.slice, options.timezone || 'UTC');
        if (!sliceValid) throw new Error(errorOrDays);
    }

    const domainMatch: Record<string, any> = {};
    if (options.domain) domainMatch.website = options.domain;

    const tz = options.timezone || 'UTC';

    let from = new Date(options.from);
    let to = new Date(options.to);

    if (options.slice === 'month') {
        from = dayjs(from).tz(tz).startOf('month').toDate();
        to = dayjs(to).tz(tz).startOf('month').toDate();
    } else if (options.slice === 'day') {
        from = dayjs(from).tz(tz).startOf('day').toDate();
        to = dayjs(to).tz(tz).startOf('day').toDate();
    }

    return { granularity, domainMatch, from, to, timezone: tz };
}

function getAggregationPipeline(
    options: TimelineAggregationOptions,
    customMatch?: Record<string, any>
): any[] {
    const { domainMatch, granularity, from, to, timezone: tz } = prepareTimelineAggregation(options);

    const aggregation = [
        {
            $match: {
                project_id: 'test_project',
                created_at: {
                    $gte: new Date(options.from),
                    $lte: new Date(options.to)
                },
                ...domainMatch,
                ...customMatch
            }
        },
        {
            $group: {
                _id: {
                    date: {
                        $dateTrunc: { date: "$created_at", unit: granularity, timezone: tz }
                    }
                },
                count: { $sum: 1 }
            }
        },
        {
            $densify: {
                field: "_id.date",
                range: {
                    step: 1,
                    unit: granularity,
                    bounds: [from, to]
                }
            }
        }
    ];

    return aggregation;
}

describe('TimelineService Timezone Support', () => {
    describe('prepareTimelineAggregation', () => {
        it('should use default UTC timezone when not specified', () => {
            const options: TimelineAggregationOptions = {
                from: Date.now(),
                to: Date.now() + 86400000 * 3,
                slice: 'day',
                forced: true
            };

            const result = prepareTimelineAggregation(options);
            expect(result.timezone).toBe('UTC');
        });

        it('should use specified timezone', () => {
            const options: TimelineAggregationOptions = {
                from: Date.now(),
                to: Date.now() + 86400000 * 3,
                slice: 'day',
                timezone: 'Asia/Shanghai',
                forced: true
            };

            const result = prepareTimelineAggregation(options);
            expect(result.timezone).toBe('Asia/Shanghai');
        });

        it('should align day boundaries using specified timezone - UTC vs UTC+8', () => {
            const utcDate = new Date('2026-01-01T16:00:00Z');
            const optionsUTC: TimelineAggregationOptions = {
                from: utcDate.getTime(),
                to: utcDate.getTime() + 86400000 * 3,
                slice: 'day',
                timezone: 'UTC',
                forced: true
            };

            const optionsShanghai: TimelineAggregationOptions = {
                from: utcDate.getTime(),
                to: utcDate.getTime() + 86400000 * 3,
                slice: 'day',
                timezone: 'Asia/Shanghai',
                forced: true
            };

            const resultUTC = prepareTimelineAggregation(optionsUTC);
            const resultShanghai = prepareTimelineAggregation(optionsShanghai);

            expect(resultUTC.from).not.toEqual(resultShanghai.from);
            expect(resultUTC.to).not.toEqual(resultShanghai.to);
        });

        it('should align month boundaries using specified timezone', () => {
            const utcDate = new Date('2026-01-31T16:00:00Z');
            const optionsUTC: TimelineAggregationOptions = {
                from: utcDate.getTime(),
                to: utcDate.getTime() + 86400000 * 60,
                slice: 'month',
                timezone: 'UTC',
                forced: true
            };

            const optionsShanghai: TimelineAggregationOptions = {
                from: utcDate.getTime(),
                to: utcDate.getTime() + 86400000 * 60,
                slice: 'month',
                timezone: 'Asia/Shanghai',
                forced: true
            };

            const resultUTC = prepareTimelineAggregation(optionsUTC);
            const resultShanghai = prepareTimelineAggregation(optionsShanghai);

            expect(resultUTC.from.getUTCMonth()).toBe(0);
            expect(resultShanghai.from.getUTCHours()).not.toBe(resultUTC.from.getUTCHours());
        });

        it('should validate slice validity with timezone awareness', () => {
            const start = new Date('2026-01-01T00:00:00+08:00').getTime();
            const end = new Date('2026-01-03T00:00:00+08:00').getTime();

            const options: TimelineAggregationOptions = {
                from: start,
                to: end,
                slice: 'day',
                timezone: 'Asia/Shanghai'
            };

            expect(() => prepareTimelineAggregation(options)).not.toThrow();
        });
    });

    describe('Aggregation Pipeline Generation', () => {
        it('should include timezone in $dateTrunc aggregation', () => {
            const options: TimelineAggregationOptions = {
                from: Date.now(),
                to: Date.now() + 86400000 * 3,
                slice: 'day',
                timezone: 'America/New_York',
                forced: true
            };

            const pipeline = getAggregationPipeline(options);
            const groupStage = pipeline.find((stage: any) => stage.$group);

            expect(groupStage).toBeDefined();
            expect(groupStage?.$group._id.date.$dateTrunc.timezone).toBe('America/New_York');
        });

        it('should use UTC timezone by default in aggregation', () => {
            const options: TimelineAggregationOptions = {
                from: Date.now(),
                to: Date.now() + 86400000 * 3,
                slice: 'day',
                forced: true
            };

            const pipeline = getAggregationPipeline(options);
            const groupStage = pipeline.find((stage: any) => stage.$group);

            expect(groupStage?.$group._id.date.$dateTrunc.timezone).toBe('UTC');
        });

        it('should use correct granularity based on slice', () => {
            const options: TimelineAggregationOptions = {
                from: Date.now(),
                to: Date.now() + 86400000 * 3,
                slice: 'hour',
                forced: true
            };

            const pipeline = getAggregationAggregation(options);
            const groupStage = pipeline.find((stage: any) => stage.$group);

            expect(groupStage?.$group._id.date.$dateTrunc.unit).toBe('hour');
        });
    });

    describe('Cross-Day Bucket Scenarios', () => {
        it('should handle cross-day UTC+8 timezone correctly', () => {
            const crossDayTime = new Date('2026-01-01T23:00:00Z').getTime();
            const nextDayTime = new Date('2026-01-02T01:00:00Z').getTime();

            const optionsUTC: TimelineAggregationOptions = {
                from: crossDayTime,
                to: nextDayTime + 86400000,
                slice: 'day',
                timezone: 'UTC',
                forced: true
            };

            const optionsShanghai: TimelineAggregationOptions = {
                from: crossDayTime,
                to: nextDayTime + 86400000,
                slice: 'day',
                timezone: 'Asia/Shanghai',
                forced: true
            };

            const resultUTC = prepareTimelineAggregation(optionsUTC);
            const resultShanghai = prepareTimelineAggregation(optionsShanghai);

            expect(resultUTC.from.getUTCDate()).toBe(1);
            expect(resultShanghai.from.getUTCHours()).toBe(16);
        });

        it('should generate different $densify bounds for different timezones', () => {
            const time = new Date('2026-01-01T16:00:00Z').getTime();

            const optionsUTC: TimelineAggregationOptions = {
                from: time,
                to: time + 86400000 * 2,
                slice: 'day',
                timezone: 'UTC',
                forced: true
            };

            const optionsShanghai: TimelineAggregationOptions = {
                from: time,
                to: time + 86400000 * 2,
                slice: 'day',
                timezone: 'Asia/Shanghai',
                forced: true
            };

            const pipelineUTC = getAggregationAggregation(optionsUTC);
            const pipelineShanghai = getAggregationAggregation(optionsShanghai);

            const densifyUTC = pipelineUTC.find((stage: any) => stage.$densify);
            const densifyShanghai = pipelineShanghai.find((stage: any) => stage.$densify);

            expect(densifyUTC?.$densify.range.bounds[0]).not.toEqual(densifyShanghai?.$densify.range.bounds[0]);
        });
    });

    describe('Filter Combination Scenarios', () => {
        it('should include domain filter in match stage', () => {
            const options: TimelineAggregationOptions = {
                from: Date.now(),
                to: Date.now() + 86400000 * 3,
                slice: 'day',
                domain: 'example.com',
                forced: true
            };

            const pipeline = getAggregationAggregation(options);
            const matchStage = pipeline.find((stage: any) => stage.$match);

            expect(matchStage?.$match.website).toBe('example.com');
        });

        it('should combine custom filters with existing match', () => {
            const options: TimelineAggregationOptions = {
                from: Date.now(),
                to: Date.now() + 86400000 * 3,
                slice: 'day',
                forced: true
            };

            const customMatch = {
                'metadata.category': 'analytics'
            };

            const pipeline = getAggregationAggregation(options, customMatch);
            const matchStage = pipeline.find((stage: any) => stage.$match);

            expect(matchStage?.$match['metadata.category']).toBe('analytics');
            expect(matchStage?.$match.created_at).toBeDefined();
        });

        it('should combine timezone, domain, and custom filters', () => {
            const options: TimelineAggregationOptions = {
                from: Date.now(),
                to: Date.now() + 86400000 * 3,
                slice: 'day',
                timezone: 'Europe/London',
                domain: 'example.co.uk',
                forced: true
            };

            const customMatch = { 'browser.name': 'Chrome' };
            const pipeline = getAggregationAggregation(options, customMatch);
            const matchStage = pipeline.find((stage: any) => stage.$match);
            const groupStage = pipeline.find((stage: any) => stage.$group);

            expect(matchStage?.$match.website).toBe('example.co.uk');
            expect(matchStage?.$match['browser.name']).toBe('Chrome');
            expect(groupStage?.$group._id.date.$dateTrunc.timezone).toBe('Europe/London');
        });
    });
});

function getAggregationAggregation(
    options: TimelineAggregationOptions,
    customMatch?: Record<string, any>
): any[] {
    return getAggregationPipeline(options, customMatch);
}
