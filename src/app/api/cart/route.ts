import { addToCart, clearCart, updateCartItem, viewCart } from "@/core/cart";
import { readBody, requireUser, route } from "@/core/http";
import { addToCartInput, updateCartInput } from "@/core/schemas";

export const GET = route(async (req) => viewCart(await requireUser(req)));
export const POST = route(async (req) => addToCart(await requireUser(req), await readBody(req, addToCartInput)));
export const PATCH = route(async (req) => updateCartItem(await requireUser(req), await readBody(req, updateCartInput)));
export const DELETE = route(async (req) => clearCart(await requireUser(req)));
