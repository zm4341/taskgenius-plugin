// The real moment, for dates in local time (the shared mock formats in UTC and
// knows no other format than YYYY-MM-DD). Loaded by path, as the module name
// maps to the mock.
jest.mock("obsidian", () => {
	const path = require("path");
	const fs = require("fs");
	const actual = jest.requireActual("../__mocks__/obsidian");
	const dir = fs.realpathSync(path.join(__dirname, "../../node_modules/obsidian"));
	return {
		...actual,
		moment: require(path.join(dir, "..", "moment", "moment.js")),
	};
});

import { App, MetadataCache } from "obsidian";
import { WriteAPI } from "@/dataflow/api/WriteAPI";
import type { Task } from "@/types/task";
import {
	NOW,
	SCENARIOS,
	TODAY,
	userAutoDateManager,
	userTaskStatuses,
} from "./status-date-scenarios";

beforeAll(() => {
	// Only the date; the rest of the timers stay real
	jest.useFakeTimers({
		now: NOW,
		doNotFake: [
			"nextTick",
			"setImmediate",
			"setTimeout",
			"clearTimeout",
			"setInterval",
			"clearInterval",
			"queueMicrotask",
			"performance",
		],
	});
});

afterAll(() => {
	jest.useRealTimers();
});

interface SetupOptions {
	/** What the index says the status of the task is; the mark on the line by default */
	indexStatus?: string;
	settings?: Record<string, unknown>;
	autoDateManager?: Record<string, unknown> | null;
	metadata?: Record<string, unknown>;
}

const DONE_MARKS = userTaskStatuses.completed.split("|");

function setup(line: string, options: SetupOptions = {}) {
	let content = line;
	const markOnLine = line.match(/\[([^\]]*)\]/)?.[1] ?? " ";
	const status = options.indexStatus ?? markOnLine;

	const vault: any = {
		getAbstractFileByPath: (path: string) => ({ path }),
		read: async () => content,
		modify: async (_file: unknown, next: string) => {
			content = next;
		},
	};
	const app = new App();
	(app as any).workspace = {
		...(app as any).workspace,
		trigger: jest.fn(),
		on: jest.fn(() => ({ unload: () => {} })),
	};
	const plugin: any = {
		settings: {
			preferMetadataFormat: "tasks",
			projectTagPrefix: { tasks: "project", dataview: "project" },
			contextTagPrefix: { tasks: "@", dataview: "context" },
			taskStatuses: userTaskStatuses,
			autoDateManager:
				options.autoDateManager === null
					? undefined
					: options.autoDateManager ?? userAutoDateManager,
			...options.settings,
		},
	};
	const task = {
		id: "1",
		content: "任务",
		filePath: "Test.md",
		line: 0,
		completed: DONE_MARKS.includes(status),
		status,
		originalMarkdown: line,
		metadata: { tags: [], children: [], ...options.metadata },
	} as unknown as Task;
	const writeAPI = new WriteAPI(
		app as any,
		vault,
		new MetadataCache() as any,
		plugin,
		async (id: string) => (id === "1" ? task : null),
	);
	return { writeAPI, task, read: () => content };
}

// The ways a view changes a status
const WAYS: Array<
	[string, (api: WriteAPI, mark: string) => Promise<{ success: boolean }>]
> = [
	[
		"updateTaskStatus with the mark",
		(api, mark) => api.updateTaskStatus({ taskId: "1", status: mark }),
	],
	[
		"updateTaskStatus with the mark and completed",
		(api, mark) =>
			api.updateTaskStatus({
				taskId: "1",
				status: mark,
				completed: DONE_MARKS.includes(mark),
			}),
	],
	[
		"updateTask with the mark",
		(api, mark) =>
			api.updateTask({ taskId: "1", updates: { status: mark } }),
	],
	[
		"updateTask with the mark and completed",
		(api, mark) =>
			api.updateTask({
				taskId: "1",
				updates: { status: mark, completed: DONE_MARKS.includes(mark) },
			}),
	],
];

for (const [way, change] of WAYS) {
	describe(way, () => {
		for (const { name, before, mark, after } of SCENARIOS) {
			it(name, async () => {
				const { writeAPI, read } = setup(before);

				const result = await change(writeAPI, mark);

				expect(result.success).toBe(true);
				expect(read()).toBe(after);
			});
		}
	});
}

describe("updateTaskStatus", () => {
	it("completes and reopens with the completed flag alone", async () => {
		const done = setup("- [/] 任务 🛫 2026-10-01");
		await done.writeAPI.updateTaskStatus({ taskId: "1", completed: true });
		expect(done.read()).toBe(`- [x] 任务 ✅ ${TODAY}`);

		const reopened = setup("- [x] 任务 ✅ 2026-10-01");
		await reopened.writeAPI.updateTaskStatus({
			taskId: "1",
			completed: false,
		});
		expect(reopened.read()).toBe("- [ ] 任务");
	});

	it("goes by the mark on the line, as the index can be behind", async () => {
		// The index still has the task in progress, the line is completed
		const { writeAPI, read } = setup("- [x] 任务 ✅ 2026-10-01", {
			indexStatus: "/",
		});

		await writeAPI.updateTaskStatus({ taskId: "1", status: "/" });

		expect(read()).toBe(`- [/] 任务 🛫 ${TODAY}`);
	});

	it("takes the task it is given instead of looking it up", async () => {
		const { writeAPI, task, read } = setup("- [ ] 任务");

		await writeAPI.updateTaskStatus({ taskId: "other", task, status: "x" });

		expect(read()).toBe(`- [x] 任务 ✅ ${TODAY}`);
	});

	it("only touches the dates that are managed", async () => {
		const noComplete = setup("- [ ] 任务", {
			autoDateManager: { ...userAutoDateManager, manageCompletedDate: false },
		});
		await noComplete.writeAPI.updateTaskStatus({ taskId: "1", status: "x" });
		expect(noComplete.read()).toBe("- [x] 任务");

		// A completed date it does not manage stays when the task is reopened
		const keep = setup("- [x] 任务 ✅ 2026-10-01", {
			autoDateManager: { ...userAutoDateManager, manageCompletedDate: false },
		});
		await keep.writeAPI.updateTaskStatus({ taskId: "1", status: "/" });
		expect(keep.read()).toBe(`- [/] 任务 ✅ 2026-10-01 🛫 ${TODAY}`);

		const noStart = setup("- [ ] 任务", {
			autoDateManager: { ...userAutoDateManager, manageStartDate: false },
		});
		await noStart.writeAPI.updateTaskStatus({ taskId: "1", status: "/" });
		expect(noStart.read()).toBe("- [/] 任务");

		const noCancel = setup("- [-] 任务 ❌ 2026-10-01", {
			autoDateManager: { ...userAutoDateManager, manageCancelledDate: false },
		});
		await noCancel.writeAPI.updateTaskStatus({ taskId: "1", status: " " });
		expect(noCancel.read()).toBe("- [ ] 任务 ❌ 2026-10-01");
	});

	it("manages nothing without autoDateManager in the settings", async () => {
		const { writeAPI, read } = setup("- [/] 任务 🛫 2026-10-01", {
			autoDateManager: null,
		});

		await writeAPI.updateTaskStatus({ taskId: "1", status: "x" });

		expect(read()).toBe("- [x] 任务 🛫 2026-10-01");
	});

	it("writes the marker and the format of the settings", async () => {
		const autoDateManager = {
			...userAutoDateManager,
			completedDateMarker: "🏁",
			completedDateFormat: "YYYY-MM-DD HH:mm",
		};

		const done = setup("- [ ] 任务", { autoDateManager });
		await done.writeAPI.updateTaskStatus({ taskId: "1", status: "x" });
		expect(done.read()).toBe(`- [x] 任务 🏁 ${TODAY} 12:00`);

		// The date and its time go, and ✅ counts as a completed date too
		const reopened = setup(`- [x] 任务 🏁 ${TODAY} 12:00 #a ✅ 2026-10-01`, {
			autoDateManager,
		});
		await reopened.writeAPI.updateTaskStatus({ taskId: "1", status: "/" });
		expect(reopened.read()).toBe(`- [/] 任务 #a 🛫 ${TODAY}`);
	});

	it("writes Dataview fields in the Dataview format", async () => {
		const settings = { preferMetadataFormat: "dataview" };

		const start = setup("- [ ] 任务", { settings });
		await start.writeAPI.updateTaskStatus({ taskId: "1", status: "/" });
		expect(start.read()).toBe(`- [/] 任务 [start:: ${TODAY}]`);

		const done = setup("- [/] 任务 [start:: 2026-10-01]", { settings });
		await done.writeAPI.updateTaskStatus({ taskId: "1", status: "x" });
		expect(done.read()).toBe(`- [x] 任务 [completion:: ${TODAY}]`);

		const cancelled = setup("- [x] 任务 [completion:: 2026-10-01]", { settings });
		await cancelled.writeAPI.updateTaskStatus({ taskId: "1", status: "-" });
		expect(cancelled.read()).toBe(`- [-] 任务 [cancelled:: ${TODAY}]`);

		const reopened = setup("- [-] 任务 [cancelled:: 2026-10-01]", { settings });
		await reopened.writeAPI.updateTaskStatus({ taskId: "1", status: " " });
		expect(reopened.read()).toBe("- [ ] 任务");
	});

	it("takes Dataview dates off a line in the emoji format, and the other way round", async () => {
		const emoji = setup("- [x] 任务 [completion:: 2026-10-01]");
		await emoji.writeAPI.updateTaskStatus({ taskId: "1", status: "/" });
		expect(emoji.read()).toBe(`- [/] 任务 🛫 ${TODAY}`);

		const dataview = setup("- [x] 任务 ✅ 2026-10-01", {
			settings: { preferMetadataFormat: "dataview" },
		});
		await dataview.writeAPI.updateTaskStatus({ taskId: "1", status: "/" });
		expect(dataview.read()).toBe(`- [/] 任务 [start:: ${TODAY}]`);
	});

	it("leaves a line alone when it has no checkbox it can change", async () => {
		const { writeAPI, read } = setup("1. [x] 任务 ✅ 2026-10-01");

		await writeAPI.updateTaskStatus({ taskId: "1", status: "/" });

		expect(read()).toBe("1. [x] 任务 ✅ 2026-10-01");
	});

	it("handles a mark that means something in a replacement pattern", async () => {
		const { writeAPI, read } = setup("- [x] 任务 ✅ 2026-10-01");

		await writeAPI.updateTaskStatus({ taskId: "1", status: "$" });

		expect(read()).toBe("- [$] 任务 ✅ 2026-10-01");
	});
});

describe("updateTask", () => {
	it("reopens with the completed flag alone", async () => {
		const { writeAPI, read } = setup("- [x] 任务 ✅ 2026-10-01");

		await writeAPI.updateTask({ taskId: "1", updates: { completed: false } });

		expect(read()).toBe("- [ ] 任务");
	});

	it("leaves the dates when the status stays", async () => {
		// A full copy of the task goes through here when another field changes
		const { writeAPI, read } = setup("- [/] 任务 🛫 2026-10-01 ✅ 2026-10-02");

		await writeAPI.updateTask({ taskId: "1", updates: { status: "/" } });

		expect(read()).toBe("- [/] 任务 🛫 2026-10-01 ✅ 2026-10-02");
	});

	it("goes by the mark on the line, as the index can be behind", async () => {
		const { writeAPI, read } = setup("- [x] 任务 ✅ 2026-10-01", {
			indexStatus: "/",
		});

		await writeAPI.updateTask({ taskId: "1", updates: { status: "/" } });

		expect(read()).toBe(`- [/] 任务 🛫 ${TODAY}`);
	});

	it("does not add a completed date when the caller passes one", async () => {
		const completedDate = new Date(2026, 8, 30, 12).getTime();
		const { writeAPI, read } = setup("- [/] 任务 🛫 2026-10-01");

		await writeAPI.updateTask({
			taskId: "1",
			updates: {
				status: "x",
				completed: true,
				metadata: { completedDate } as any,
			},
		});

		// The date of the caller, not today; the start date goes
		expect(read()).toBe("- [x] 任务 ✅ 2026-09-30");
	});

	it("still takes the other dates off when the caller passes a completed date", async () => {
		const { writeAPI, read } = setup(
			"- [-] 任务 ❌ 2026-10-01 🛫 2026-09-01",
		);

		await writeAPI.updateTask({
			taskId: "1",
			updates: {
				status: "x",
				completed: true,
				metadata: { completedDate: new Date(2026, 9, 2, 12).getTime() } as any,
			},
		});

		expect(read()).toBe("- [x] 任务 ✅ 2026-10-02");
	});

	it("keeps the dates of the new status when other metadata is rewritten with it", async () => {
		const start = new Date(2026, 9, 1, 12).getTime();
		const { writeAPI, task, read } = setup("- [/] 任务 ⏫ 🛫 2026-10-01", {
			metadata: { priority: 4, startDate: start },
		});

		await writeAPI.updateTask({
			taskId: "1",
			updates: {
				status: "x",
				completed: true,
				metadata: { ...task.metadata, priority: 3 } as any,
			},
		});

		// The metadata is built again from the task, and the start date it
		// still has must not come back
		expect(read()).toBe(`- [x] 任务 🔼 ✅ ${TODAY}`);
	});

	it("keeps the dates of the new status when the content is rewritten with it", async () => {
		const { writeAPI, read } = setup("- [x] 旧任务 ✅ 2026-10-01");

		await writeAPI.updateTask({
			taskId: "1",
			updates: { status: "/", content: "新任务" },
		});

		expect(read()).toBe(`- [/] 新任务 🛫 ${TODAY}`);
	});

	it("manages the dates of every task of a bulk change", async () => {
		const { writeAPI, read } = setup("- [ ] 任务");

		const summary = await writeAPI.updateTasksSequentially([
			{ taskId: "1", updates: { status: "/" } },
			{ taskId: "1", updates: { status: "x", completed: true } },
		]);

		expect(summary.successCount).toBe(2);
		expect(read()).toBe(`- [x] 任务 ✅ ${TODAY}`);
	});
});
