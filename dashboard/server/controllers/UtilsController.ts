import mongoose from "mongoose";
import { endOfDay, endOfMonth, endOfWeek, startOfDay, startOfMonth, startOfWeek } from "date-fns";
import { UTCDate } from "@date-fns/utc";
import { Slice } from "~/shared/services/DateService";
import { AggModel } from "~/shared/schema/aggregation/AggSchema";
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc.js';
import timezone from 'dayjs/plugin/timezone.js';
dayjs.extend(utc);
dayjs.extend(timezone);

type BaseOptions = {
    project_id: string,
    from: number,
    to: number,
    domain?: string,
    slice: Slice,
    timezone?: string
}

export type TimelineOptions = BaseOptions & {
    ignoreSliceSize?: boolean
}

export type AggregateOptions = {
    project_id: string,
    date: Date,
    override: boolean,
    domains: string[],
    timezone?: string
}



export class StandardController {
    constructor(private data_type: string, private parse: (e: any) => number) { }

    async getTimeline(options: TimelineOptions): Promise<any[]> {
        console.error('Must implement executeTimeline');
        return [];
    }

    async getAggregated(options: BaseOptions) {
        const { project_id, domain, timezone: tz } = options;
        const timezone = tz || 'UTC';

        const from = dayjs(options.from).tz(timezone).startOf('day').toDate();
        const to = dayjs(options.to).tz(timezone).endOf('day').toDate();

        const aggregation: any[] = [
            {
                $match: {
                    project_id: new mongoose.Types.ObjectId(project_id),
                    data_type: this.data_type,
                    date: { $gte: from, $lte: to },
                    domain: domain ?? { $exists: true }
                }
            },
            {
                $group: {
                    _id: {
                        $dateTrunc: {
                            date: "$date",
                            unit: "day",
                            timezone: timezone
                        }
                    },
                    count: {
                        [this.data_type === 'bouncing' ? '$avg' : '$sum']: "$data"
                    }
                }
            },
            {
                $project: {
                    _id: 0,
                    date: "$_id",
                    count: 1
                }
            },
            {
                $densify: {
                    field: "date",
                    range: {
                        step: 1,
                        unit: "day",
                        bounds: [from, to]
                    }
                }
            },
            {
                $project: {
                    _id: "$date",
                    count: {
                        $ifNull: ["$count", 0]
                    }
                }
            }
        ];

        const data = await AggModel.aggregate(aggregation);
        return data;

    }

    async executeDynamic(options: BaseOptions) {
        const start = performance.now();
        if (options.slice === 'day') {
            const aggregated = await this.getAggregated(options);
            if (aggregated.findIndex(e => e.count != 0) != -1) {
                const end = performance.now();
                return { time: end - start, data: aggregated }
            }
        }
        const data = await this.getTimeline(options);
        const end = performance.now();
        return { time: end - start, data }
    }

    async aggregate(options: AggregateOptions) {
        const { project_id, timezone: tz } = options;
        const timezone = tz || 'UTC';

        const date = dayjs(options.date).tz(timezone).startOf('day').toDate();

        for (const domain of options.domains) {

            if (options.override === false) {
                const exists = await AggModel.exists({ project_id, date, domain, data_type: this.data_type });
                if (exists) continue;
            }

            const data = await this.getTimeline({ 
                project_id, 
                from: dayjs(date).tz(timezone).startOf('day').getTime(), 
                to: dayjs(date).tz(timezone).endOf('day').getTime(), 
                slice: 'day', 
                domain, 
                ignoreSliceSize: true,
                timezone
            });
            if (data.length == 0) continue;

            await AggModel.updateOne({ project_id, date, domain, data_type: this.data_type }, {
                data: this.parse(data[0])
            }, { upsert: true });

        }
    }

}
