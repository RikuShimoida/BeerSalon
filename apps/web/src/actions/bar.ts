"use server";

import { prisma } from "@/lib/prisma";
import { createClient } from "@/lib/supabase/server";
import {
	BAR_LIST_LIMIT,
	FAVORITE_BAR_LIST_LIMIT,
	USER_POST_LIST_LIMIT,
	VIEW_HISTORY_LIST_LIMIT,
} from "./list-limits";
import { POST_AUTHOR_SELECT } from "./public-user-select";

export async function getBars(params?: {
	q?: string;
	city?: string;
	categories?: string[];
	origins?: string[];
}) {
	type BeerMenusCategoryFilter = {
		some: { beer: { beerCategory: { name: { in: string[] } } } };
	};
	type OriginPair = { country: { name: string }; name: string };
	type BeerMenusOriginFilter = {
		some: { beer: { region: { OR: OriginPair[] } } };
	};

	const where: {
		isActive: boolean;
		city?: string;
		OR?: Array<{
			name?: { contains: string; mode: "insensitive" };
			description?: { contains: string; mode: "insensitive" };
		}>;
		// Why not: カテゴリと産地を単一の some に同居させると「同一の1杯が両条件を満たす」縛りになる。
		// 別々のビールで満たしてよい店舗単位の AND にするため、条件ごとに独立した beerMenus.some を
		// AND 配列で並べる（Issue #491）。
		AND?: Array<
			| { beerMenus: BeerMenusCategoryFilter }
			| { beerMenus: BeerMenusOriginFilter }
		>;
	} = {
		isActive: true,
	};

	const keyword = params?.q?.trim();
	if (keyword) {
		where.OR = [
			{ name: { contains: keyword, mode: "insensitive" } },
			{ description: { contains: keyword, mode: "insensitive" } },
		];
	}

	if (params?.city) {
		where.city = params.city;
	}

	const categories = params?.categories ?? [];
	const hasCategories = categories.length > 0;

	// Why not: origin は「国/地域」ペアのカンマ区切り複数値。国名・地域名の両方が揃った
	// 妥当なペアだけを OR 条件に採用し、片側欠けの不正値は無視する。
	const originPairs: OriginPair[] = (params?.origins ?? [])
		.map((origin) => {
			const parts = origin.split("/");
			const countryName = parts[0]?.trim();
			const regionName = parts[1]?.trim();
			return countryName && regionName
				? { country: { name: countryName }, name: regionName }
				: null;
		})
		.filter((pair): pair is OriginPair => pair !== null);

	const andConditions: NonNullable<typeof where.AND> = [];

	if (hasCategories) {
		andConditions.push({
			beerMenus: {
				some: { beer: { beerCategory: { name: { in: categories } } } },
			},
		});
	}

	if (originPairs.length > 0) {
		andConditions.push({
			beerMenus: { some: { beer: { region: { OR: originPairs } } } },
		});
	}

	if (andConditions.length > 0) {
		where.AND = andConditions;
	}

	const bars = await prisma.bar.findMany({
		where,
		include: {
			barImages: {
				where: {
					imageType: "exterior",
				},
				orderBy: {
					sortOrder: "asc",
				},
				take: 1,
			},
		},
		// Why not id: "asc": take で頭打ちにすると「最古 BAR_LIST_LIMIT 件」になり、
		// 店舗数が上限を超えた際に新規登録店が検索・地図から無言で欠落する。他一覧と揃えて
		// createdAt 降順（新しい順）で頭打ちにする。同一 createdAt でも順序を決定的にするため id 降順を第2キーに添える。
		orderBy: [{ createdAt: "desc" }, { id: "desc" }],
		take: BAR_LIST_LIMIT,
	});

	return bars.map((bar) => ({
		id: bar.id.toString(),
		name: bar.name,
		prefecture: bar.prefecture,
		city: bar.city,
		imageUrl: bar.previewImageUrl || bar.barImages[0]?.imageUrl,
		latitude: bar.latitude?.toString() ?? null,
		longitude: bar.longitude?.toString() ?? null,
	}));
}

export async function getBarDetail(barId: string) {
	const supabase = await createClient();
	const {
		data: { user },
	} = await supabase.auth.getUser();

	let currentUserId: string | null = null;
	if (user) {
		const userProfile = await prisma.userProfile.findUnique({
			where: {
				userAuthId: user.id,
			},
		});
		currentUserId = userProfile?.id ?? null;
	}

	const bar = await prisma.bar.findUnique({
		where: {
			id: BigInt(barId),
			isActive: true,
		},
		include: {
			barImages: {
				orderBy: {
					sortOrder: "asc",
				},
			},
			openingHours: {
				orderBy: [
					{
						dayOfWeek: "asc",
					},
					{
						sortOrder: "asc",
					},
				],
			},
			beerMenus: {
				where: {
					isActive: true,
				},
				include: {
					beer: {
						include: {
							brewery: true,
							beerCategory: true,
							region: true,
						},
					},
					sizes: {
						orderBy: {
							sortOrder: "asc",
						},
					},
				},
				orderBy: {
					id: "asc",
				},
			},
			foodMenus: {
				where: {
					isActive: true,
				},
				orderBy: {
					id: "asc",
				},
			},
			barPaymentMethods: {
				include: {
					paymentMethod: true,
				},
				orderBy: {
					paymentMethod: {
						displayOrder: "asc",
					},
				},
			},
			posts: {
				include: {
					user: { select: POST_AUTHOR_SELECT },
					postImages: {
						orderBy: {
							sortOrder: "asc",
						},
					},
					postLikes: currentUserId
						? {
								where: {
									userId: currentUserId,
								},
							}
						: false,
					_count: {
						select: {
							postLikes: true,
						},
					},
				},
				orderBy: {
					createdAt: "desc",
				},
				take: USER_POST_LIST_LIMIT,
			},
			articles: {
				where: {
					status: "published",
					deletedAt: null,
				},
				orderBy: {
					publishedAt: "desc",
				},
			},
			coupons: {
				where: {
					isActive: true,
				},
				include: {
					userCoupons: currentUserId
						? {
								where: {
									userId: currentUserId,
								},
							}
						: false,
				},
				orderBy: {
					createdAt: "desc",
				},
			},
			barEvents: {
				where: {
					isActive: true,
					OR: [
						{ endDate: { gte: new Date() } },
						{ endDate: null, startDate: { gte: new Date() } },
					],
				},
				orderBy: {
					startDate: "asc",
				},
			},
		},
	});

	if (!bar) {
		return null;
	}

	return {
		...bar,
		id: bar.id.toString(),
		latitude: bar.latitude?.toString(),
		longitude: bar.longitude?.toString(),
		barImages: bar.barImages.map((img) => ({
			...img,
			id: img.id.toString(),
			barId: img.barId.toString(),
		})),
		openingHours: bar.openingHours.map((oh) => ({
			...oh,
			id: oh.id.toString(),
			barId: oh.barId.toString(),
		})),
		paymentMethods: bar.barPaymentMethods.map((bpm) => ({
			id: bpm.paymentMethod.id.toString(),
			name: bpm.paymentMethod.name,
			displayOrder: bpm.paymentMethod.displayOrder,
		})),
		beerMenus: bar.beerMenus.map((menu) => ({
			...menu,
			id: menu.id.toString(),
			barId: menu.barId.toString(),
			beerId: menu.beerId.toString(),
			sizes: menu.sizes.map((size) => ({
				id: size.id.toString(),
				sizeName: size.sizeName,
				price: size.price,
				sortOrder: size.sortOrder,
			})),
			beer: {
				...menu.beer,
				id: menu.beer.id.toString(),
				beerCategoryId: menu.beer.beerCategoryId.toString(),
				breweryId: menu.beer.breweryId?.toString(),
				abv: menu.beer.abv?.toString(),
				origin: menu.beer.region?.name ?? null,
				brewery: menu.beer.brewery
					? {
							...menu.beer.brewery,
							id: menu.beer.brewery.id.toString(),
						}
					: null,
				beerCategory: {
					...menu.beer.beerCategory,
					id: menu.beer.beerCategory.id.toString(),
				},
			},
		})),
		foodMenus: bar.foodMenus.map((menu) => ({
			...menu,
			id: menu.id.toString(),
			barId: menu.barId.toString(),
		})),
		posts: bar.posts.map(({ postLikes, _count, ...post }) => ({
			...post,
			id: post.id.toString(),
			barId: post.barId.toString(),
			likeCount: _count.postLikes,
			isLikedByCurrentUser: Array.isArray(postLikes)
				? postLikes.length > 0
				: false,
			postImages: post.postImages.map((img) => ({
				...img,
				id: img.id.toString(),
				postId: img.postId.toString(),
			})),
		})),
		articles: bar.articles.map((article) => ({
			...article,
			id: article.id.toString(),
			barId: article.barId.toString(),
		})),
		coupons: bar.coupons.map((coupon) => ({
			id: coupon.id.toString(),
			barId: coupon.barId.toString(),
			title: coupon.title,
			description: coupon.description,
			usageLimit: coupon.usageLimit,
			usedCount: coupon.usedCount,
			validFrom: coupon.validFrom,
			validUntil: coupon.validUntil,
			isObtained: Array.isArray(coupon.userCoupons)
				? coupon.userCoupons.length > 0
				: false,
		})),
		events: bar.barEvents.map((event) => ({
			...event,
			id: event.id.toString(),
			barId: event.barId.toString(),
		})),
	};
}

export async function getFavoriteBars() {
	const supabase = await createClient();
	const {
		data: { user },
	} = await supabase.auth.getUser();

	if (!user) {
		return null;
	}

	const userProfile = await prisma.userProfile.findUnique({
		where: {
			userAuthId: user.id,
		},
	});

	if (!userProfile) {
		return null;
	}

	const favoriteBars = await prisma.favoriteBar.findMany({
		where: {
			userId: userProfile.id,
		},
		include: {
			bar: {
				include: {
					barImages: {
						orderBy: {
							sortOrder: "asc",
						},
						take: 4,
					},
				},
			},
		},
		orderBy: {
			createdAt: "desc",
		},
		take: FAVORITE_BAR_LIST_LIMIT,
	});

	return favoriteBars.map((favorite) => ({
		id: favorite.id.toString(),
		createdAt: favorite.createdAt,
		bar: {
			id: favorite.bar.id.toString(),
			name: favorite.bar.name,
			prefecture: favorite.bar.prefecture,
			city: favorite.bar.city,
			images: favorite.bar.barImages.map((img) => ({
				id: img.id.toString(),
				imageUrl: img.imageUrl,
				imageType: img.imageType,
			})),
		},
	}));
}

export async function addFavoriteBar(barId: string) {
	const supabase = await createClient();
	const {
		data: { user },
	} = await supabase.auth.getUser();

	if (!user) {
		throw new Error("Not authenticated");
	}

	const userProfile = await prisma.userProfile.findUnique({
		where: {
			userAuthId: user.id,
		},
	});

	if (!userProfile) {
		throw new Error("User profile not found");
	}

	await prisma.favoriteBar.create({
		data: {
			userId: userProfile.id,
			barId: BigInt(barId),
		},
	});
}

export async function removeFavoriteBar(barId: string) {
	const supabase = await createClient();
	const {
		data: { user },
	} = await supabase.auth.getUser();

	if (!user) {
		throw new Error("Not authenticated");
	}

	const userProfile = await prisma.userProfile.findUnique({
		where: {
			userAuthId: user.id,
		},
	});

	if (!userProfile) {
		throw new Error("User profile not found");
	}

	await prisma.favoriteBar.delete({
		where: {
			userId_barId: {
				userId: userProfile.id,
				barId: BigInt(barId),
			},
		},
	});
}

export async function isFavoriteBar(barId: string) {
	const supabase = await createClient();
	const {
		data: { user },
	} = await supabase.auth.getUser();

	if (!user) {
		return false;
	}

	const userProfile = await prisma.userProfile.findUnique({
		where: {
			userAuthId: user.id,
		},
	});

	if (!userProfile) {
		return false;
	}

	const favorite = await prisma.favoriteBar.findUnique({
		where: {
			userId_barId: {
				userId: userProfile.id,
				barId: BigInt(barId),
			},
		},
	});

	return favorite !== null;
}

export async function recordViewHistory(barId: string) {
	const supabase = await createClient();
	const {
		data: { user },
	} = await supabase.auth.getUser();

	if (!user) {
		return;
	}

	const userProfile = await prisma.userProfile.findUnique({
		where: {
			userAuthId: user.id,
		},
	});

	if (!userProfile) {
		return;
	}

	await prisma.viewHistory.upsert({
		where: {
			userId_barId: {
				userId: userProfile.id,
				barId: BigInt(barId),
			},
		},
		update: {
			viewedAt: new Date(),
		},
		create: {
			userId: userProfile.id,
			barId: BigInt(barId),
		},
	});
}

export async function getViewHistories() {
	const supabase = await createClient();
	const {
		data: { user },
	} = await supabase.auth.getUser();

	if (!user) {
		return null;
	}

	const userProfile = await prisma.userProfile.findUnique({
		where: {
			userAuthId: user.id,
		},
	});

	if (!userProfile) {
		return null;
	}

	const viewHistories = await prisma.viewHistory.findMany({
		where: {
			userId: userProfile.id,
		},
		include: {
			bar: {
				include: {
					barImages: {
						orderBy: {
							sortOrder: "asc",
						},
						take: 1,
					},
				},
			},
		},
		orderBy: {
			viewedAt: "desc",
		},
		take: VIEW_HISTORY_LIST_LIMIT,
	});

	return viewHistories.map((history) => ({
		id: history.id.toString(),
		viewedAt: history.viewedAt,
		bar: {
			id: history.bar.id.toString(),
			name: history.bar.name,
			prefecture: history.bar.prefecture,
			city: history.bar.city,
			imageUrl: history.bar.barImages[0]?.imageUrl,
		},
	}));
}

export async function getBeerRegions() {
	const regions = await prisma.region.findMany({
		where: {
			isActive: true,
		},
		include: {
			country: true,
		},
		orderBy: [
			{
				country: {
					name: "asc",
				},
			},
			{
				name: "asc",
			},
		],
	});

	const grouped: Record<string, string[]> = {};

	for (const region of regions) {
		const countryName = region.country.name;

		if (!grouped[countryName]) {
			grouped[countryName] = [];
		}

		grouped[countryName].push(region.name);
	}

	return grouped;
}
