import type { Cmd } from '../cmd.ts';

export const bilibiliDynamicMonitor: Cmd = {
    id: 'bilibili-dynamic-monitor',
    title: 'Bilibili Dynamic Monitor 插件帮助',
    cmd: [
        {
            groupName: '核心指令',
            isAdmin: true,
            instructions: [
                {
                    cmd: '#bili dyn add <主播uid>',
                    desc: '添加主播到动态监听列表',
                },
                {
                    cmd: '#bili dyn remove <主播uid>',
                    desc: '从动态监听列表移除主播',
                },
            ],
        },
        {
            groupName: '核心指令',
            instructions: [
                {
                    cmd: '#bili dyn latest <主播uid>',
                    desc: '查看主播最新一条动态',
                },
                {
                    cmd: '#bili dyn list',
                    desc: '查看当前正在监听动态状态的主播列表',
                },
            ],
        },
        {
            groupName: '辅助指令',
            instructions: [
                {
                    cmd: '#bili live help',
                    desc: '查看直播状态监听指令帮助',
                },
                {
                    cmd: '#bili dyn help',
                    desc: '查询动态状态监听指令帮助',
                },
            ],
        },
        {
            groupName: '辅助指令',
            isSuperAdmin: true,
            instructions: [
                {
                    cmd: '#bili user help',
                    desc: '查询 Bilibili 用户登录指令帮助',
                    onlyPrivate: true,
                },
            ],
        },
        {
            groupName: '监听管理指令',
            isAdmin: true,
            instructions: [
                {
                    cmd: '#bili dyn max',
                    desc: '查看当前会话动态监听上限',
                },
            ],
        },
        {
            groupName: '监听管理指令',
            isSuperAdmin: true,
            instructions: [
                {
                    cmd: '#bili dyn max <监听数>',
                    desc: '设置当前群动态监听上限',
                    onlyGroup: true,
                },
                {
                    cmd: '#bili dyn max <监听数> <group|private> <id>',
                    desc: '修改指定会话动态监听上限',
                    onlyPrivate: true,
                },
            ],
        },
        {
            groupName: '全量动态订阅',
            isSuperAdmin: true,
            instructions: [
                {
                    cmd: '#bili dyn all',
                    desc: '查看当前会话的全量动态订阅状态',
                },
                {
                    cmd: '#bili dyn all on',
                    desc: '开启全量动态订阅 (推送关注列表全部新动态, 仅关注流模式 V2 有效)',
                },
                {
                    cmd: '#bili dyn all off',
                    desc: '关闭全量动态订阅',
                },
            ],
        },
        {
            groupName: '合集视频监听',
            isAdmin: true,
            instructions: [
                {
                    cmd: '#bili collection add <系列/合集链接>',
                    desc: '添加 UP 主的系列或合集到合集监听',
                },
                {
                    cmd: '#bili collection add <主播uid> <列表id> [series|season]',
                    desc: '按 UID 与列表 id 添加, 省略类型时自动识别',
                },
                {
                    cmd: '#bili collection remove <列表id> [series|season]',
                    desc: '取消当前会话对某个列表的监听',
                },
            ],
        },
        {
            groupName: '合集视频监听',
            instructions: [
                {
                    cmd: '#bili collection list',
                    desc: '查看当前会话正在监听的系列与合集',
                },
                {
                    cmd: '#bili collection help',
                    desc: '查看合集视频监听指令帮助',
                },
            ],
        },
        {
            groupName: '监听管理指令',
            isAdmin: true,
            instructions: [
                {
                    cmd: '#bili collection max',
                    desc: '查看当前会话的合集监听上限',
                },
            ],
        },
        {
            groupName: '监听管理指令',
            isSuperAdmin: true,
            instructions: [
                {
                    cmd: '#bili collection max <监听数>',
                    desc: '设置当前群合集监听上限',
                    onlyGroup: true,
                },
                {
                    cmd: '#bili collection max <监听数> <group|private> <id>',
                    desc: '修改指定会话合集监听上限',
                    onlyPrivate: true,
                },
            ],
        },
    ],
};
