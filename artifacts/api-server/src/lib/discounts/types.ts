export type DiscountCategory = "shopping" | "experiences" | "holiday" | "cars";
export type DiscountScope = "local" | "national" | "international";

export interface RawDiscount {
  id: string;
  category: DiscountCategory;
  title: string;
  merchant: string;
  description: string;
  originalPrice: number;
  discountedPrice: number;
  currency: string;
  location: string;
  scope: DiscountScope;
  imageUrl: string;
  externalUrl: string;
  expiresAt?: string | null;
  scarcity?: string | null;
}

export interface DiscoverySource {
  id: string;
  fetch(): Promise<RawDiscount[]>;
}

export interface NormalizedDiscount extends RawDiscount {
  percentOff: number;
  source: string;
  fetchedAt: string;
}
