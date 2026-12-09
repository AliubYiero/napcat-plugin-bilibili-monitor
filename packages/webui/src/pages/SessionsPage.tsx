import {
    Fragment,
    useCallback,
    useEffect,
    useMemo,
    useState,
} from 'react';
import { PUSH_TYPE_OPTIONS } from 'shared';
import {
    IconCheck,
    IconGroup,
    IconRefresh,
    IconSearch,
    IconX,
} from '../components/Icons';
import { showToast } from '../hooks/useToast';
import type { PushType, SessionInfo } from '../types';
import { noAuthFetch } from '../utils/api';
import { describePushTypes } from '../utils/sessionPushTypes';

type TabType = 'group' | 'private';

/** 会话唯一键（群号与 QQ 号可能重号，需带类型） */
function sessionKey(session: SessionInfo): string {
    return `${session.type}:${session.id}`;
}

/** 七个推送类型候选值（全选快捷用, 顺序与候选项一致） */
const ALL_PUSH_TYPES = PUSH_TYPE_OPTIONS.map(
    (option) => String(option.value) as PushType,
);

export default function SessionsPage() {
    const [sessions, setSessions] = useState<SessionInfo[]>([]);
    const [loading, setLoading] = useState(true);
    const [tab, setTab] = useState<TabType>('group');
    const [search, setSearch] = useState('');
    const [selectAll, setSelectAll] = useState(false);
    const [selected, setSelected] = useState<Set<string>>(new Set());
    /** 当前展开推送类型编辑区的会话键; 同一时刻只展开一行 */
    const [expanded, setExpanded] = useState<string | null>(null);
    const [pushTypesBusy, setPushTypesBusy] = useState<string | null>(
        null,
    );

    const fetchSessions = useCallback(async () => {
        setLoading(true);
        try {
            const res = await noAuthFetch<SessionInfo[]>('/sessions');
            if (res.code === 0 && res.data) {
                setSessions(res.data);
            }
        } catch {
            showToast('获取会话列表失败', 'error');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        fetchSessions();
    }, [fetchSessions]);

    const groups = useMemo(
        () => sessions.filter((s) => s.type === 'group'),
        [sessions],
    );
    const friends = useMemo(
        () => sessions.filter((s) => s.type === 'private'),
        [sessions],
    );

    const current = tab === 'group' ? groups : friends;
    const filtered = current.filter((s) => {
        if (!search) return true;
        const q = search.toLowerCase();
        return s.name?.toLowerCase().includes(q) || s.id.includes(q);
    });

    const switchTab = (next: TabType) => {
        setTab(next);
        setSearch('');
        setSelected(new Set());
        setSelectAll(false);
        setExpanded(null);
    };

    const toggleSession = async (
        session: SessionInfo,
        enabled: boolean,
    ) => {
        try {
            await noAuthFetch(
                `/sessions/${session.type}/${session.id}/config`,
                {
                    method: 'POST',
                    body: JSON.stringify({ enabled }),
                },
            );
            setSessions((prev) =>
                prev.map((s) =>
                    sessionKey(s) === sessionKey(session)
                        ? { ...s, enabled }
                        : s,
                ),
            );
            showToast(
                `已${enabled ? '启用' : '禁用'} ${session.name || session.id}`,
                'success',
            );
        } catch {
            showToast('操作失败', 'error');
        }
    };

    const togglePushTypesExpanded = (session: SessionInfo) => {
        const key = sessionKey(session);
        setExpanded((prev) => (prev === key ? null : key));
    };

    /** 提交本会话的推送类型清单 (null = 跟随全局), 用响应就地刷新该行 */
    const updatePushTypes = async (
        session: SessionInfo,
        pushTypes: PushType[] | null,
    ) => {
        const key = sessionKey(session);
        setPushTypesBusy(key);
        try {
            const res = await noAuthFetch<{
                pushTypes: PushType[] | null;
                effectivePushTypes: PushType[];
            }>(`/sessions/${session.type}/${session.id}/config`, {
                method: 'POST',
                body: JSON.stringify({ pushTypes }),
            });
            if (res.code === 0 && res.data) {
                const updated = res.data;
                setSessions((prev) =>
                    prev.map((item) =>
                        sessionKey(item) === key
                            ? {
                                  ...item,
                                  pushTypes: updated.pushTypes,
                                  effectivePushTypes:
                                      updated.effectivePushTypes,
                              }
                            : item,
                    ),
                );
            }
        } catch {
            showToast('更新推送类型失败', 'error');
        } finally {
            setPushTypesBusy(null);
        }
    };

    /** 点击某个类型: 在生效值基础上增减, 立即提交 */
    const togglePushType = (
        session: SessionInfo,
        pushType: PushType,
    ) => {
        const current =
            session.pushTypes ?? session.effectivePushTypes ?? [];
        const next = current.includes(pushType)
            ? current.filter((item) => item !== pushType)
            : [...current, pushType];
        void updatePushTypes(session, next);
    };

    const bulkToggle = async (enabled: boolean) => {
        const ids = filtered
            .filter((s) => selected.has(sessionKey(s)))
            .map((s) => s.id);
        if (ids.length === 0) {
            showToast('请先选择会话', 'warning');
            return;
        }
        try {
            await noAuthFetch('/sessions/bulk-config', {
                method: 'POST',
                body: JSON.stringify({ type: tab, enabled, ids }),
            });
            setSessions((prev) =>
                prev.map((s) =>
                    s.type === tab && selected.has(sessionKey(s))
                        ? { ...s, enabled }
                        : s,
                ),
            );
            showToast(
                `已批量${enabled ? '启用' : '禁用'} ${ids.length} 个会话`,
                'success',
            );
            setSelected(new Set());
            setSelectAll(false);
        } catch {
            showToast('批量操作失败', 'error');
        }
    };

    const toggleSelect = (session: SessionInfo) => {
        const key = sessionKey(session);
        setSelected((prev) => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
        });
    };

    const toggleSelectAll = () => {
        if (selectAll) {
            setSelected(new Set());
        } else {
            setSelected(new Set(filtered.map(sessionKey)));
        }
        setSelectAll(!selectAll);
    };

    if (loading) {
        return (
            <div className="flex items-center justify-center h-64 empty-state">
                <div className="flex flex-col items-center gap-3">
                    <div className="loading-spinner text-primary" />
                    <div className="text-gray-400 text-sm">
                        加载会话列表中...
                    </div>
                </div>
            </div>
        );
    }

    const tabs: { id: TabType; label: string; count: number }[] = [
        { id: 'group', label: '群聊', count: groups.length },
        { id: 'private', label: '好友', count: friends.length },
    ];

    return (
        <div className="space-y-4">
            {/* Tab 切换 */}
            <div className="flex items-center gap-1 border-b border-gray-100 dark:border-gray-800 animate-fade-in-down">
                {tabs.map((t) => (
                    <button
                        type="button"
                        key={t.id}
                        className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px transition-colors ${
                            tab === t.id
                                ? 'border-primary text-primary'
                                : 'border-transparent text-gray-400 hover:text-gray-600 dark:hover:text-gray-300'
                        }`}
                        onClick={() => switchTab(t.id)}
                    >
                        {t.label} ({t.count})
                    </button>
                ))}
            </div>

            {/* 工具栏 */}
            <div className="flex flex-col sm:flex-row items-start sm:items-center gap-3 animate-fade-in-down">
                <div className="relative flex-1 w-full sm:max-w-xs">
                    <IconSearch
                        size={14}
                        className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400"
                    />
                    <input
                        className="input-field pl-9"
                        placeholder={
                            tab === 'group'
                                ? '搜索群名称或群号...'
                                : '搜索好友昵称或 QQ...'
                        }
                        value={search}
                        onChange={(e) => {
                            setSearch(e.target.value);
                            setExpanded(null);
                        }}
                    />
                </div>
                <div className="flex items-center gap-2">
                    <button
                        type="button"
                        className="btn btn-ghost text-xs"
                        onClick={fetchSessions}
                    >
                        <IconRefresh size={13} />
                        刷新
                    </button>
                    {selected.size > 0 && (
                        <>
                            <button
                                type="button"
                                className="btn btn-primary text-xs animate-scale-in"
                                onClick={() => bulkToggle(true)}
                            >
                                <IconCheck size={13} />
                                批量启用 ({selected.size})
                            </button>
                            <button
                                type="button"
                                className="btn btn-danger text-xs animate-scale-in"
                                onClick={() => bulkToggle(false)}
                            >
                                <IconX size={13} />
                                批量禁用 ({selected.size})
                            </button>
                        </>
                    )}
                </div>
            </div>

            {/* 统计 */}
            <p className="text-xs text-gray-400">
                共 {current.length} 个
                {tab === 'group' ? '群' : '好友'}，
                {current.filter((s) => s.enabled).length} 个已启用
                {search && `，搜索到 ${filtered.length} 个`}
            </p>

            {/* 会话列表 */}
            <div className="card overflow-hidden animate-fade-in-up">
                <table className="w-full text-sm stagger-rows">
                    <thead>
                        <tr className="text-left text-xs text-gray-400 border-b border-gray-100 dark:border-gray-800 bg-gray-50/50 dark:bg-white/[0.02]">
                            <th className="py-2.5 px-4 font-medium w-10">
                                <input
                                    type="checkbox"
                                    checked={selectAll}
                                    onChange={toggleSelectAll}
                                    className="rounded border-gray-300 dark:border-gray-600"
                                />
                            </th>
                            <th className="py-2.5 px-4 font-medium">
                                {tab === 'group' ? '群名称' : '昵称'}
                            </th>
                            <th className="py-2.5 px-4 font-medium">
                                {tab === 'group' ? '群号' : 'QQ'}
                            </th>
                            {tab === 'group' && (
                                <th className="py-2.5 px-4 font-medium">
                                    成员
                                </th>
                            )}
                            <th className="py-2.5 px-4 font-medium">
                                推送类型
                            </th>
                            <th className="py-2.5 px-4 font-medium text-right">
                                状态
                            </th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-50 dark:divide-gray-800/50">
                        {filtered.map((session) => {
                            const key = sessionKey(session);
                            const isExpanded = expanded === key;
                            const isFollowing =
                                session.pushTypes === null ||
                                session.pushTypes === undefined;
                            const effective =
                                session.effectivePushTypes ?? [];
                            return (
                                <Fragment key={key}>
                                    <tr className="hover:bg-gray-50/50 dark:hover:bg-white/[0.02] transition-colors">
                                        <td className="py-2.5 px-4">
                                            <input
                                                type="checkbox"
                                                checked={selected.has(
                                                    key,
                                                )}
                                                onChange={() =>
                                                    toggleSelect(
                                                        session,
                                                    )
                                                }
                                                className="rounded border-gray-300 dark:border-gray-600"
                                            />
                                        </td>
                                        <td className="py-2.5 px-4">
                                            <span className="text-gray-800 dark:text-gray-200 font-medium">
                                                {session.name ||
                                                    (tab === 'group'
                                                        ? '未知群'
                                                        : '未知好友')}
                                            </span>
                                            {session.dynAll && (
                                                <span
                                                    className="ml-2 inline-block rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary align-middle"
                                                    title="已开启全量动态订阅: 接收整个关注列表的新动态"
                                                >
                                                    全量
                                                </span>
                                            )}
                                        </td>
                                        <td className="py-2.5 px-4 font-mono text-xs text-gray-500">
                                            {session.id}
                                        </td>
                                        {tab === 'group' && (
                                            <td className="py-2.5 px-4 text-xs text-gray-500">
                                                {session.memberCount}/
                                                {
                                                    session.maxMemberCount
                                                }
                                            </td>
                                        )}
                                        <td className="py-2.5 px-4">
                                            <button
                                                type="button"
                                                className={`text-xs hover:underline ${
                                                    isFollowing
                                                        ? 'text-gray-500 dark:text-gray-400'
                                                        : 'text-primary'
                                                }`}
                                                aria-expanded={
                                                    isExpanded
                                                }
                                                title="点击编辑本会话的推送变化类型"
                                                onClick={() =>
                                                    togglePushTypesExpanded(
                                                        session,
                                                    )
                                                }
                                            >
                                                {describePushTypes(
                                                    session.pushTypes ??
                                                        null,
                                                    effective,
                                                )}
                                            </button>
                                        </td>
                                        <td className="py-2.5 px-4 text-right">
                                            <label className="toggle">
                                                <input
                                                    type="checkbox"
                                                    checked={
                                                        session.enabled
                                                    }
                                                    onChange={() =>
                                                        toggleSession(
                                                            session,
                                                            !session.enabled,
                                                        )
                                                    }
                                                />
                                                <div className="slider" />
                                            </label>
                                        </td>
                                    </tr>
                                    {isExpanded && (
                                        <tr className="bg-gray-50/40 dark:bg-white/[0.015]">
                                            <td
                                                colSpan={
                                                    tab === 'group'
                                                        ? 6
                                                        : 5
                                                }
                                                className="px-4 py-3"
                                            >
                                                <div className="flex flex-wrap items-center gap-1.5">
                                                    {PUSH_TYPE_OPTIONS.map(
                                                        (option) => {
                                                            const value =
                                                                String(
                                                                    option.value,
                                                                ) as PushType;
                                                            const active =
                                                                effective.includes(
                                                                    value,
                                                                );
                                                            return (
                                                                <button
                                                                    key={
                                                                        value
                                                                    }
                                                                    type="button"
                                                                    className={`rounded-full px-2.5 py-1 text-xs transition-colors ${
                                                                        active
                                                                            ? 'bg-primary text-white'
                                                                            : 'bg-gray-100 text-gray-500 hover:bg-gray-200 dark:bg-white/[0.06] dark:text-gray-400 dark:hover:bg-white/[0.1]'
                                                                    }`}
                                                                    aria-pressed={
                                                                        active
                                                                    }
                                                                    disabled={
                                                                        pushTypesBusy ===
                                                                        key
                                                                    }
                                                                    onClick={() =>
                                                                        togglePushType(
                                                                            session,
                                                                            value,
                                                                        )
                                                                    }
                                                                >
                                                                    {
                                                                        option.label
                                                                    }
                                                                </button>
                                                            );
                                                        },
                                                    )}
                                                    <span className="mx-1 h-4 w-px bg-gray-200 dark:bg-gray-700" />
                                                    <button
                                                        type="button"
                                                        className="text-xs text-gray-500 hover:text-primary dark:text-gray-400"
                                                        disabled={
                                                            pushTypesBusy ===
                                                            key
                                                        }
                                                        onClick={() =>
                                                            void updatePushTypes(
                                                                session,
                                                                null,
                                                            )
                                                        }
                                                    >
                                                        跟随全局
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="text-xs text-gray-500 hover:text-primary dark:text-gray-400"
                                                        disabled={
                                                            pushTypesBusy ===
                                                            key
                                                        }
                                                        onClick={() =>
                                                            void updatePushTypes(
                                                                session,
                                                                [
                                                                    ...ALL_PUSH_TYPES,
                                                                ],
                                                            )
                                                        }
                                                    >
                                                        全选
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="text-xs text-gray-500 hover:text-primary dark:text-gray-400"
                                                        disabled={
                                                            pushTypesBusy ===
                                                            key
                                                        }
                                                        onClick={() =>
                                                            void updatePushTypes(
                                                                session,
                                                                [],
                                                            )
                                                        }
                                                    >
                                                        清空
                                                    </button>
                                                </div>
                                                <p className="mt-2 text-[11px] text-gray-400">
                                                    当前
                                                    {isFollowing
                                                        ? '跟随全局'
                                                        : '自定义'}
                                                    ；开播 @ 订阅与
                                                    @全体成员跟随「开播」
                                                </p>
                                            </td>
                                        </tr>
                                    )}
                                </Fragment>
                            );
                        })}
                    </tbody>
                </table>

                {filtered.length === 0 && (
                    <div className="py-12 text-center empty-state">
                        <IconGroup
                            size={32}
                            className="mx-auto text-gray-300 dark:text-gray-600 mb-3"
                        />
                        <p className="text-gray-400 text-sm">
                            {search
                                ? '没有匹配的会话'
                                : tab === 'group'
                                  ? '暂无群数据'
                                  : '暂无好友数据'}
                        </p>
                    </div>
                )}
            </div>
        </div>
    );
}
