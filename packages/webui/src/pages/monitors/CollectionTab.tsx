import { useMemo, useState } from 'react';
import type {
    CollectionKind,
    CollectionMonitorView,
    MonitorTargetInput,
} from 'shared';
import { IconPlus, IconRefresh, IconX } from '../../components/Icons';
import type { SessionInfo } from '../../types';
import {
    collectionKindLabel,
    describeCollectionHealth,
    formatRelative,
    sessionKey,
    sessionName,
} from '../../utils/monitorView';
import ConfirmDialog from './ConfirmDialog';

interface CollectionTabProps {
    collection: CollectionMonitorView[];
    sessions: SessionInfo[];
    loggedIn: boolean;
    loading: boolean;
    onAdd: () => void;
    onRefresh: () => void;
    onRemove: (
        mid: string,
        kind: CollectionKind,
        listId: string,
        target: MonitorTargetInput,
    ) => Promise<void>;
}

interface PendingRemove {
    mid: string;
    kind: CollectionKind;
    listId: string;
    name: string;
    target: MonitorTargetInput;
}

const TONE_CLASSES: Record<string, string> = {
    ok: 'bg-emerald-50 text-emerald-600 dark:bg-emerald-500/10 dark:text-emerald-400',
    warn: 'bg-amber-50 text-amber-600 dark:bg-amber-500/10 dark:text-amber-400',
    error: 'bg-red-50 text-red-600 dark:bg-red-500/10 dark:text-red-400',
    idle: 'bg-gray-100 text-gray-500 dark:bg-white/5 dark:text-gray-400',
    info: 'bg-sky-50 text-sky-600 dark:bg-sky-500/10 dark:text-sky-400',
};

export default function CollectionTab({
    collection,
    sessions,
    loggedIn,
    loading,
    onAdd,
    onRefresh,
    onRemove,
}: CollectionTabProps) {
    const [pendingRemove, setPendingRemove] =
        useState<PendingRemove | null>(null);
    const [removing, setRemoving] = useState(false);

    const rows = useMemo(
        () =>
            [...collection].sort((left, right) => {
                if (left.mid !== right.mid) {
                    return left.mid < right.mid ? -1 : 1;
                }
                return left.name.localeCompare(right.name, 'zh-CN');
            }),
        [collection],
    );

    const confirmRemove = async () => {
        if (!pendingRemove) return;
        setRemoving(true);
        try {
            await onRemove(
                pendingRemove.mid,
                pendingRemove.kind,
                pendingRemove.listId,
                pendingRemove.target,
            );
        } finally {
            setRemoving(false);
            setPendingRemove(null);
        }
    };

    return (
        <div className="space-y-3">
            {!loggedIn && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-700 dark:border-amber-500/20 dark:bg-amber-500/10 dark:text-amber-400">
                    当前未登录 B
                    站，合集监听不会轮询；请先私聊机器人发送{' '}
                    <span className="font-medium">
                        #bili user login
                    </span>{' '}
                    扫码登录。
                </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs text-gray-400">
                    共 {rows.length}{' '}
                    个合集监听，轮询节拍与动态监听一致
                </div>
                <div className="flex items-center gap-2">
                    <button
                        type="button"
                        className="btn-secondary flex items-center gap-1 px-3 py-1.5 text-xs"
                        onClick={onRefresh}
                        disabled={loading}
                    >
                        <IconRefresh size={14} />
                        刷新
                    </button>
                    <button
                        type="button"
                        className="flex items-center gap-1 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-white disabled:opacity-60"
                        onClick={onAdd}
                    >
                        <IconPlus size={14} />
                        新增监听
                    </button>
                </div>
            </div>

            {rows.length === 0 ? (
                <div className="card px-4 py-10 text-center">
                    <p className="text-sm text-gray-500 dark:text-gray-400">
                        暂无合集视频监听
                    </p>
                    <p className="mt-1 text-xs text-gray-400">
                        绑定 UP 主的系列或合集后，新投稿会自动推送卡片
                    </p>
                    <button
                        type="button"
                        className="mt-4 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-white disabled:opacity-60"
                        onClick={onAdd}
                    >
                        新增第一个监听
                    </button>
                </div>
            ) : (
                <div className="card overflow-hidden">
                    <div className="overflow-x-auto">
                        <table className="w-full min-w-[760px] text-sm">
                            <thead>
                                <tr className="border-b border-gray-100 text-left text-xs text-gray-400 dark:border-gray-800">
                                    <th className="px-4 py-2 font-medium">
                                        列表
                                    </th>
                                    <th className="px-4 py-2 font-medium">
                                        UP
                                    </th>
                                    <th className="px-4 py-2 font-medium">
                                        类型
                                    </th>
                                    <th className="px-4 py-2 font-medium">
                                        目标会话
                                    </th>
                                    <th className="px-4 py-2 font-medium">
                                        最近检查
                                    </th>
                                    <th className="px-4 py-2 font-medium">
                                        状态
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                {rows.map((row) => {
                                    const key = `${row.mid}:${row.kind}:${row.listId}`;
                                    const badge =
                                        describeCollectionHealth(
                                            row.health,
                                        );
                                    return (
                                        <tr
                                            key={key}
                                            className="border-b border-gray-50 last:border-0 dark:border-gray-800/60"
                                        >
                                            <td className="px-4 py-2.5">
                                                <div className="text-gray-800 dark:text-gray-200">
                                                    {row.name}
                                                </div>
                                                <div className="mt-0.5 text-[11px] text-gray-400">
                                                    列表 id{' '}
                                                    {row.listId}
                                                </div>
                                            </td>
                                            <td className="px-4 py-2.5">
                                                <div className="flex items-center gap-2.5">
                                                    <div className="relative flex h-8 w-8 flex-shrink-0 items-center justify-center overflow-hidden rounded-full bg-gray-100 text-xs text-gray-400 dark:bg-white/[0.06]">
                                                        {row.uname.slice(
                                                            0,
                                                            1,
                                                        )}
                                                        {row.avatar && (
                                                            <img
                                                                src={
                                                                    row.avatar
                                                                }
                                                                alt=""
                                                                className="absolute inset-0 h-full w-full object-cover"
                                                                loading="lazy"
                                                                referrerPolicy="no-referrer"
                                                                onError={(
                                                                    event,
                                                                ) => {
                                                                    event.currentTarget.style.display =
                                                                        'none';
                                                                }}
                                                            />
                                                        )}
                                                    </div>
                                                    <div className="min-w-0">
                                                        <div className="truncate font-medium text-gray-800 dark:text-gray-200">
                                                            {
                                                                row.uname
                                                            }
                                                        </div>
                                                        <div className="font-mono text-[11px] text-gray-400">
                                                            UID{' '}
                                                            {row.mid}
                                                        </div>
                                                    </div>
                                                </div>
                                            </td>
                                            <td className="px-4 py-2.5 text-xs text-gray-500 dark:text-gray-400">
                                                {collectionKindLabel(
                                                    row.kind,
                                                )}
                                            </td>
                                            <td className="px-4 py-2.5">
                                                <div className="flex flex-wrap gap-1.5">
                                                    {row.targets.map(
                                                        (target) => (
                                                            <span
                                                                key={sessionKey(
                                                                    target.type,
                                                                    target.id,
                                                                )}
                                                                className="flex items-center gap-1 rounded-md bg-gray-100 px-2 py-0.5 text-[11px] text-gray-600 dark:bg-white/5 dark:text-gray-300"
                                                            >
                                                                {sessionName(
                                                                    sessions,
                                                                    target.type,
                                                                    target.id,
                                                                )}
                                                                <button
                                                                    type="button"
                                                                    className="text-gray-400 hover:text-red-500"
                                                                    aria-label="取消该会话的监听"
                                                                    onClick={() =>
                                                                        setPendingRemove(
                                                                            {
                                                                                mid: row.mid,
                                                                                kind: row.kind,
                                                                                listId: row.listId,
                                                                                name: row.name,
                                                                                target,
                                                                            },
                                                                        )
                                                                    }
                                                                >
                                                                    <IconX
                                                                        size={
                                                                            12
                                                                        }
                                                                    />
                                                                </button>
                                                            </span>
                                                        ),
                                                    )}
                                                </div>
                                            </td>
                                            <td className="px-4 py-2.5 text-xs text-gray-500 dark:text-gray-400">
                                                {row.health
                                                    .lastCheckAt ===
                                                null
                                                    ? '尚未检查'
                                                    : formatRelative(
                                                          row.health
                                                              .lastCheckAt,
                                                      )}
                                            </td>
                                            <td className="px-4 py-2.5">
                                                <span
                                                    className={`inline-flex rounded-md px-2 py-0.5 text-[11px] ${TONE_CLASSES[badge.tone] ?? TONE_CLASSES.info}`}
                                                    title={
                                                        badge.detail
                                                    }
                                                >
                                                    {badge.label}
                                                </span>
                                                <div className="mt-1 text-[11px] text-gray-400">
                                                    {badge.detail}
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            <ConfirmDialog
                open={pendingRemove !== null}
                title="取消合集监听"
                message={
                    pendingRemove
                        ? `确定不再向该会话推送「${pendingRemove.name}」的新投稿吗？`
                        : ''
                }
                confirmLabel="取消监听"
                busy={removing}
                onCancel={() => setPendingRemove(null)}
                onConfirm={() => void confirmRemove()}
            />
        </div>
    );
}
