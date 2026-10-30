/**
 * B 站关注关系与关注分组接口
 *
 * 关注流模式需要真的关注主播, 因此这是全仓库第一组「写操作」接口:
 * 全部为 POST + `application/x-www-form-urlencoded` + `csrf` (见 authRequest.authPostForm)。
 *
 * 端点:
 * - GET  /x/relation/tags             关注分组列表
 * - POST /x/relation/tag/create       创建分组
 * - GET  /x/relation/tag/user         目标用户所在的分组 (未关注时 data 为 `{}`)
 * - POST /x/relation/modify           关注 / 取关
 * - POST /x/relation/tags/addUsers    修改分组成员
 */
import authRequest, { authPostForm } from './authRequest';

const RELATION_TAGS_URL = 'https://api.bilibili.com/x/relation/tags';
const RELATION_TAG_CREATE_URL =
    'https://api.bilibili.com/x/relation/tag/create';
const RELATION_TAG_USER_URL =
    'https://api.bilibili.com/x/relation/tag/user';
const RELATION_MODIFY_URL =
    'https://api.bilibili.com/x/relation/modify';
const RELATION_TAG_ADD_USERS_URL =
    'https://api.bilibili.com/x/relation/tags/addUsers';

/** B 站写操作的常见错误码 (只列本插件会区分处理的) */
export const RELATION_ERRORS = {
    /** csrf 校验失败 */
    CSRF_INVALID: -111,
    /** 未登录 */
    NOT_LOGGED_IN: -101,
    /** 因对方隐私设置, 还不能关注 */
    PRIVACY: 22002,
    /** 关注失败, 已达关注上限 */
    FOLLOW_LIMIT: 22009,
    /** 账号已注销, 无法完成操作 */
    ACCOUNT_CANCELLED: 22013,
    /** 已经关注用户, 无法重复关注 */
    ALREADY_FOLLOWED: 22014,
    /** 分组不存在 */
    TAG_NOT_FOUND: 22104,
    /** 未关注 */
    NOT_FOLLOWED: 22105,
    /** 该分组已经存在 */
    TAG_EXISTS: 22106,
    /** 用户不存在 */
    USER_NOT_FOUND: 40061,
} as const;

/** 统一响应包 */
export interface RelationResponse {
    code: number;
    message?: string;
    ttl?: number;
}

/** 关注分组 */
export interface RelationTag {
    tagid: number;
    name: string;
    count: number;
    tip?: string;
}

/** 关注分组列表 */
export interface RelationTagsResponse extends RelationResponse {
    data?: RelationTag[];
}

/** 创建分组 */
export interface RelationTagCreateResponse extends RelationResponse {
    data?: {
        tagid?: number;
    };
}

/**
 * 目标用户所在的分组
 *
 * `data` 形如 `{ '194111': '我的同学' }`, 键是分组 id、值是分组名。
 * 未关注时返回空对象 `{}`; 用户只在默认分组中时同样不显示 (B 站行为)。
 */
export interface RelationTagUserResponse extends RelationResponse {
    data?: Record<string, string>;
}

/** 查询关注分组列表 */
export async function api_getRelationTags(): Promise<RelationTagsResponse> {
    const res =
        await authRequest.get<RelationTagsResponse>(
            RELATION_TAGS_URL,
        );
    return res.data;
}

/** 创建关注分组 (分组名最长 16 字符) */
export async function api_createRelationTag(
    name: string,
): Promise<RelationTagCreateResponse> {
    return authPostForm<RelationTagCreateResponse>(
        RELATION_TAG_CREATE_URL,
        { tag: name },
    );
}

/** 查询目标用户所在的分组 */
export async function api_getUserRelationTags(
    fid: string | number,
): Promise<RelationTagUserResponse> {
    const res = await authRequest.get<RelationTagUserResponse>(
        RELATION_TAG_USER_URL,
        { params: { fid: String(fid) } },
    );
    return res.data;
}

/** 操作用户关系: 1 关注 / 2 取关 */
export async function api_modifyRelation(
    fid: string | number,
    act: 1 | 2,
): Promise<RelationResponse> {
    return authPostForm<RelationResponse>(RELATION_MODIFY_URL, {
        fid: String(fid),
        act,
        // 关注来源: H5 关注列表, 与手动在关注页操作一致
        re_src: 106,
    });
}

/**
 * 修改分组成员
 *
 * B 站语义是「把 tagids 设置为这些分组」, 不是增量:
 * - 加入某分组: 传目标分组 id (可多个)
 * - 移出某分组但保留其它分组: 传「除该分组外的其它分组 id」
 * - 移出所有分组 (退回默认分组): 传 `0`
 */
export async function api_setRelationTags(
    fids: readonly (string | number)[],
    tagids: readonly number[],
): Promise<RelationResponse> {
    return authPostForm<RelationResponse>(
        RELATION_TAG_ADD_USERS_URL,
        {
            fids: fids.map((fid) => String(fid)).join(','),
            tagids: tagids.join(','),
        },
    );
}
