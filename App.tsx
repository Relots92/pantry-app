import AsyncStorage from '@react-native-async-storage/async-storage';
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import { StatusBar } from 'expo-status-bar';
import React, { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';

type Category = 'Pantry' | 'Fridge' | 'Freezer';

type PantryItem = {
  id: string;
  name: string;
  category: Category;
  quantity: number;
  unit: string;
  size?: string;
  barcode?: string;
  expiry: string;
  emoji: string;
};

type RecipeIngredient = {
  id: string;
  name: string;
  amount: number;
  unit: string;
};

type Recipe = {
  id: string;
  name: string;
  servings: number;
  instructions: string;
  ingredients: RecipeIngredient[];
  sourceUrl?: string;
  // Whether this recipe currently counts toward shopping-list totals.
  // Turn it on when ready to use the recipe; baking turns it off.
  countTowardTotals?: boolean;
};

type ShoppingContribution = {
  quantity: number;
  unit: string;
  recipeName: string;
  kind: 'missing' | 'restock';
};

type ShoppingEntry = {
  id: string;
  recipeId: string;
  recipeName: string;
  ingredientName: string;
  quantity: number;
  unit: string;
  kind: 'missing' | 'restock';
  checked: boolean;
  // Combined entries: every recipe that needs this ingredient, and how
  // much each one contributes (keyed by recipe:ingredient:kind), so
  // re-adding the same recipe does not double-count.
  sources?: string[];
  contributions?: Record<string, ShoppingContribution>;
};

type DraftIngredient = {
  id: string;
  name: string;
  amount: string;
  unit: string;
};

const STORAGE_KEY = '@pantry_items';
const RECIPES_STORAGE_KEY = '@pantry_recipes';
const SHOPPING_STORAGE_KEY = '@pantry_shopping';

const starterItems: PantryItem[] = [
  { id: '1', name: 'Greek Yogurt', category: 'Fridge', quantity: 2, unit: 'cups', expiry: '2026-12-24', emoji: '🥛' },
  { id: '2', name: 'Avocados', category: 'Pantry', quantity: 3, unit: 'avocados', expiry: '2026-12-27', emoji: '🥑' },
  { id: '3', name: 'Eggs', category: 'Fridge', quantity: 8, unit: 'eggs', expiry: '2027-01-04', emoji: '🥚' },
  { id: '4', name: 'Cherry Tomatoes', category: 'Fridge', quantity: 1, unit: 'pack', expiry: '2026-12-21', emoji: '🍅' },
  { id: '5', name: 'Sourdough Bread', category: 'Pantry', quantity: 1, unit: 'loaf', expiry: '2026-12-23', emoji: '🍞' },
  { id: '6', name: 'Frozen Berries', category: 'Freezer', quantity: 1, unit: 'bag', expiry: '2027-03-10', emoji: '🫐' },
];

const categoryIcons: Record<Category, string> = {
  Pantry: '🥫',
  Fridge: '🧊',
  Freezer: '❄️',
};

const fractionValues: Record<string, number> = {
  '½': 0.5,
  '⅓': 1 / 3,
  '⅔': 2 / 3,
  '¼': 0.25,
  '¾': 0.75,
  '⅛': 0.125,
  '⅜': 0.375,
  '⅝': 0.625,
  '⅞': 0.875,
};

function parseAmount(value: string) {
  const normalized = value.replace(/(\d)\s+([½⅓⅔¼¾⅛⅜⅝⅞])/g, '$1$2');
  const mixed = normalized.match(/^(\d+)\s+(\d+)\/(\d+)$/);
  if (mixed) return Number(mixed[1]) + Number(mixed[2]) / Number(mixed[3]);
  const fraction = normalized.match(/^(\d+)\/(\d+)$/);
  if (fraction) return Number(fraction[1]) / Number(fraction[2]);
  if (normalized in fractionValues) return fractionValues[normalized];
  return Number(normalized);
}

function parseIngredientLine(line: string, index: number): RecipeIngredient | null {
  const cleanLine = line.replace(/^\s*(?:[-*•]\s*|\d+[.)]\s*)/, '').trim();
  if (!cleanLine) return null;

  const amountMatch = cleanLine.match(/^(\d+\s+\d+\/\d+|\d+\s*[½⅓⅔¼¾⅛⅜⅝⅞]|\d+\/\d+|\d+(?:\.\d+)?|[½⅓⅔¼¾⅛⅜⅝⅞])\s*(.*)$/);
  let amount = 1;
  let remainder = cleanLine;
  let unit = 'pcs';
  if (amountMatch) {
    amount = parseAmount(amountMatch[1]);
    remainder = amountMatch[2].trim();
    const unitMatch = remainder.match(/^(cups?|c\.?|tablespoons?|tbsp\.?|teaspoons?|tsp\.?|fl\s?oz|millilit(?:er|re)s?|ml|lit(?:er|re)s?|l|grams?|g|kilograms?|kg|milligrams?|mg|ounces?|oz|pounds?|lbs?|cloves?|sticks?|cans?|packages?|packs?|cartons?|bottles?|bags?|jars?|loaves?|tubs?|pints?|quarts?|gallons?|dozen|pinch(?:es)?|slices?|pieces?|pcs?|eggs?|avocados?)(?:\b|$)\s*/i);
    if (unitMatch) {
      unit = displayUnitLabel(unitMatch[1].replace(/\.$/, ''));
      remainder = remainder.slice(unitMatch[0].length).trim();
    }
  } else if (/\bto taste\b/i.test(remainder)) {
    unit = 'to taste';
    remainder = remainder.replace(/\bto taste\b/i, '').trim();
  }

  const name = remainder.replace(/^[,;:\-–]+|[,;:]+$/g, '').trim();
  if (!name || !Number.isFinite(amount) || amount <= 0) return null;
  return { id: `import-${index}-${Date.now()}`, name, amount, unit };
}

function findStructuredRecipe(value: unknown): Record<string, unknown> | null {
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = findStructuredRecipe(entry);
      if (found) return found;
    }
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  const object = value as Record<string, unknown>;
  const type = object['@type'];
  const types = Array.isArray(type) ? type : [type];
  if (types.some((entry) => typeof entry === 'string' && entry.split(/[/:]/).pop() === 'Recipe')) {
    return object;
  }
  for (const entry of Object.values(object)) {
    const found = findStructuredRecipe(entry);
    if (found) return found;
  }
  return null;
}

function structuredRecipeToDraft(recipe: Record<string, unknown>) {
  const rawIngredients = Array.isArray(recipe.recipeIngredient) ? recipe.recipeIngredient : [];
  const ingredients = rawIngredients
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry, index) => parseIngredientLine(entry, index))
    .filter((entry): entry is RecipeIngredient => entry !== null);
  const instructionsValue = recipe.recipeInstructions;
  const instructions = typeof instructionsValue === 'string'
    ? instructionsValue
    : Array.isArray(instructionsValue)
      ? instructionsValue
          .map((entry) => {
            if (typeof entry === 'string') return entry;
            if (entry && typeof entry === 'object') {
              const object = entry as Record<string, unknown>;
              return typeof object.text === 'string' ? object.text : '';
            }
            return '';
          })
          .filter(Boolean)
          .join('\n')
      : '';
  return {
    name: typeof recipe.name === 'string' ? recipe.name : '',
    servings: typeof recipe.recipeYield === 'string' || typeof recipe.recipeYield === 'number'
      ? String(recipe.recipeYield).match(/\d+(?:\.\d+)?/)?.[0] ?? '2'
      : '2',
    instructions,
    ingredients,
  };
}

function parseRecipeText(text: string) {
  const jsonLdBlocks = [...text.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  for (const block of jsonLdBlocks) {
    try {
      const recipe = findStructuredRecipe(JSON.parse(block[1]));
      if (recipe) return structuredRecipeToDraft(recipe);
    } catch {
      continue;
    }
  }

  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  let name = '';
  let servings = '2';
  let inIngredients = false;
  let inInstructions = false;
  const ingredients: RecipeIngredient[] = [];
  const instructions: string[] = [];
  for (const line of lines) {
    const heading = line.replace(/:$/, '').trim();
    if (/^(ingredients?)$/i.test(heading)) {
      inIngredients = true;
      inInstructions = false;
      continue;
    }
    if (/^(instructions?|directions?|method|preparation|steps?)$/i.test(heading)) {
      inIngredients = false;
      inInstructions = true;
      continue;
    }
    if (inInstructions) {
      instructions.push(line.replace(/^\s*(?:[-*•]\s*|\d+[.)]\s*)/, ''));
      continue;
    }
    const servingMatch = line.match(/^(?:serves?|yield|makes)\s*:?\s*(\d+(?:\.\d+)?)/i);
    if (servingMatch) {
      servings = servingMatch[1];
      continue;
    }

    const parsed = parseIngredientLine(line, ingredients.length);
    if (parsed && (inIngredients || /^\s*(?:[-*•]|\d|[½⅓⅔¼¾⅛⅜⅝⅞])/.test(line))) {
      ingredients.push(parsed);
      continue;
    }
    if (!name && !inIngredients) name = line.replace(/^#+\s*/, '');
  }
  return { name, servings, instructions: instructions.join('\n'), ingredients };
}

function daysUntil(date: string) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  if (!date) return Number.POSITIVE_INFINITY;
  const expiry = new Date(`${date}T00:00:00`);
  return Math.ceil((expiry.getTime() - today.getTime()) / 86400000);
}

function expiryLabel(date: string) {
  if (!date) return 'No expiry date';
  const days = daysUntil(date);
  if (days < 0) return 'Expired';
  if (days === 0) return 'Expires today';
  if (days === 1) return 'Expires tomorrow';
  if (days <= 7) return `Expires in ${days} days`;
  return `By ${new Date(`${date}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;
}

function normalizeIngredientName(name: string) {
  const normalized = name
    .toLowerCase()
    .trim()
    // Drop prep notes after a comma or in parentheses: "brown sugar, lightly packed"
    .replace(/\([^)]*\)/g, ' ')
    .split(',')[0]
    .replace(/’/g, "'")
    // Brand / store names don't change what the item is:
    // "Land O'Lakes unsalted butter" and "Giant eggs" are butter and eggs.
    .replace(/\b(?:land o'?lakes|challenge|kerrygold|plugra|domino|c and h|king arthur|gold medal|pillsbury|betty crocker|duncan hines|philadelphia|kraft|nestle|toll house|ghirardelli|hershey'?s?|guittard|mccormick|morton|diamond crystal|arm and hammer|rumford|clabber girl|bob'?s red mill|arrowhead mills|quaker|jif|skippy|smucker'?s?|heinz|hunt'?s|progresso|barilla|de cecco|bertolli|filippo berio|california olive ranch|tabasco|frank'?s redhot|cholula|hidden valley|hellmann'?s|best foods|duke'?s|french'?s|grey poupon|kikkoman|lee kum kee|huy fong|annie'?s|horizon|organic valley|fairlife|silk|oatly|chobani|fage|dannon|yoplait|tillamook|cabot|sargento|boar'?s head|oscar mayer|hormel|tyson|perdue|foster farms|giant|weis|aldi|lidl|walmart|target|kroger|publix|safeway|shoprite|acme|wegmans|trader joe'?s|whole foods|365|simply nature|friendly farms|burman'?s|happy farms|great value|market pantry|good and gather|favorite day|kirkland signature|member'?s mark|nature'?s promise|bowl and basket|taste of inspirations|signature select|lucerne|first street|best choice|food club|shurfine|essential everyday|hy-top|white rose)\b/g, ' ')
    // Canonical names for the same ingredient written different ways
    .replace(/\b(?:light|dark) brown sugar\b/g, 'brown sugar')
    .replace(/\b(?:granulated|caster|superfine) sugar\b/g, 'sugar')
    .replace(/\bconfectioners?'? sugar\b/g, 'powdered sugar')
    .replace(/\b(?:all purpose|all-purpose|plain|ap) flour\b/g, 'flour')
    .replace(/\bheavy whipping cream\b/g, 'heavy cream')
    .replace(/\bbicarbonate of soda\b/g, 'baking soda')
    .replace(/\bcorn starch\b/g, 'cornstarch')
    // Preparation / packing / size descriptors don't change what the item is:
    // "lightly packed brown sugar" is brown sugar, "finely chopped onion" is onion.
    .replace(/\b(?:unsalted|salted|softened|melted|large|medium|small|room temperature|room temp|sifted|divided|lightly|firmly|loosely|tightly|packed|heaped|heaping|level|rounded|finely|roughly|coarsely|chopped|minced|diced|sliced|grated|shredded|peeled|crushed|fresh|frozen|thawed|drained|rinsed|cooked|uncooked|raw|ripe|organic|beaten|whisked|warm|cold|hot|soft|dry|wet)\b/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => {
      if (word.endsWith('ies') && word.length > 4) return `${word.slice(0, -3)}y`;
      if (word.endsWith('oes') && word.length > 4) return word.slice(0, -2);
      if (word.endsWith('s') && !word.endsWith('ss') && word.length > 3) return word.slice(0, -1);
      return word;
    })
    .join(' ');
  const aliases: [RegExp, string][] = [
    [/^(?:all purpose|plain|ap) flour$/, 'flour'],
    [/^(?:chickpea|chickpeas|garbanzo bean|garbanzo beans)$/, 'chickpeas'],
    [/^(?:scallion|scallions|spring onion|spring onions)$/, 'green onion'],
  ];
  return aliases.find(([pattern]) => pattern.test(normalized))?.[1] ?? normalized;
}

function ingredientNamesMatch(first: string, second: string) {
  const normalizedFirst = normalizeIngredientName(first);
  const normalizedSecond = normalizeIngredientName(second);
  if (!normalizedFirst || !normalizedSecond) return false;
  if (normalizedFirst === normalizedSecond) return true;

  const firstWords = normalizedFirst.split(' ');
  const secondWords = normalizedSecond.split(' ');
  const shorter = firstWords.length <= secondWords.length ? firstWords : secondWords;
  const longer = firstWords.length > secondWords.length ? firstWords : secondWords;
  if (!shorter.every((word) => longer.includes(word))) return false;

  const extraWords = longer.filter((word) => !shorter.includes(word));
  const distinctVariants: Record<string, string[]> = {
    milk: ['almond', 'oat', 'soy', 'coconut', 'cashew', 'chocolate', 'condensed', 'evaporated', 'powdered'],
    flour: ['almond', 'coconut', 'cassava', 'rice', 'gluten', 'bread', 'cake', 'pastry', 'whole', 'wheat', 'oat', 'corn'],
    sugar: ['brown', 'powdered'],
    oil: ['olive', 'coconut', 'sesame', 'avocado', 'canola', 'vegetable'],
    butter: ['peanut', 'almond', 'cocoa', 'apple'],
    cheese: ['cream', 'cottage', 'goat', 'blue'],
    cream: ['sour', 'ice', 'heavy', 'whipping'],
    chocolate: ['chip', 'white', 'dark', 'milk'],
    salt: ['garlic', 'onion'],
    rice: ['brown', 'wild', 'jasmine', 'basmati'],
    onion: ['green', 'spring'],
    pepper: ['bell', 'black', 'red', 'green', 'cayenne', 'chili'],
    vinegar: ['apple', 'balsamic', 'rice', 'white', 'red', 'wine'],
    sauce: ['soy', 'hot', 'tomato', 'worcestershire'],
  };
  return !shorter.some((word) => distinctVariants[word]?.some((variant) => extraWords.includes(variant)));
}

const COMMON_UNITS = [
  'pcs', 'eggs', 'avocados', 'slices', 'cloves', 'sticks', 'dozen', 'cartons', 'bottles', 'packs', 'bags', 'cans', 'jars', 'loaves', 'tubs', 'boxes',
  'ml', 'L', 'tsp', 'tbsp', 'cups', 'fl oz', 'pints', 'quarts', 'gallons', 'g', 'kg', 'oz', 'lb',
];

type UnitDimension = 'count' | 'volume' | 'weight';
type UnitMeasure = { dimension: UnitDimension; factor: number; family?: string };

function normalizeUnit(unit: string) {
  const normalized = unit.toLowerCase().trim().replace(/[.\s]/g, '');
  const aliases: Record<string, string> = {
    pieces: 'pcs', piece: 'pcs', pc: 'pcs', each: 'pcs', item: 'pcs', items: 'pcs',
    egg: 'eggs', avocado: 'avocados', banana: 'bananas', apple: 'apples', slice: 'slices', stick: 'sticks',
    carton: 'cartons', bottle: 'bottles', pack: 'packs', bag: 'bags', can: 'cans',
    jar: 'jars', loaf: 'loaves', box: 'boxes', tub: 'tubs', clove: 'cloves',
    cup: 'cups', c: 'cups', liter: 'l', litre: 'l', liters: 'l', litres: 'l',
    milliliter: 'ml', millilitre: 'ml', milliliters: 'ml', millilitres: 'ml',
    teaspoon: 'tsp', teaspoons: 'tsp', tablespoon: 'tbsp', tablespoons: 'tbsp',
    pint: 'pints', quart: 'quarts', gallon: 'gallons', 'fluidounce': 'floz',
    gram: 'g', grams: 'g', kilogram: 'kg', kilograms: 'kg', milligram: 'mg', milligrams: 'mg',
    ounce: 'oz', ounces: 'oz', pound: 'lb', pounds: 'lb', lbs: 'lb',
  };
  return aliases[normalized] ?? normalized;
}

function displayUnitLabel(unit: string) {
  const normalized = normalizeUnit(unit);
  const labels: Record<string, string> = { l: 'L', floz: 'fl oz' };
  return labels[normalized] ?? normalized;
}

function singularUnitLabel(unit: string) {
  const labels: Record<string, string> = {
    pcs: 'item', eggs: 'egg', avocados: 'avocado', slices: 'slice', cloves: 'clove',
    sticks: 'stick', cartons: 'carton', bottles: 'bottle', packs: 'pack', bags: 'bag',
    cans: 'can', jars: 'jar', loaves: 'loaf', tubs: 'tub', boxes: 'box',
  };
  return labels[normalizeUnit(unit)] ?? unit;
}

function getUnitMeasure(unit: string): UnitMeasure | null {
  const normalized = normalizeUnit(unit);
  const countFamilies: Record<string, string> = {
    pcs: 'pcs', eggs: 'eggs', avocados: 'avocados', slices: 'slices', cloves: 'cloves', sticks: 'sticks',
    bananas: 'bananas', apples: 'apples', cartons: 'cartons', bottles: 'bottles',
    packs: 'packs', bags: 'bags', cans: 'cans', jars: 'jars', loaves: 'loaves',
    tubs: 'tubs', boxes: 'boxes',
  };
  if (countFamilies[normalized]) return { dimension: 'count', factor: 1, family: countFamilies[normalized] };
  if (normalized === 'dozen') return { dimension: 'count', factor: 12, family: 'pcs' };
  if (normalized === 'ml') return { dimension: 'volume', factor: 1 };
  if (normalized === 'l') return { dimension: 'volume', factor: 1000 };
  if (normalized === 'tsp') return { dimension: 'volume', factor: 4.92892 };
  if (normalized === 'tbsp') return { dimension: 'volume', factor: 14.7868 };
  if (normalized === 'cups') return { dimension: 'volume', factor: 236.588 };
  if (normalized === 'floz') return { dimension: 'volume', factor: 29.5735 };
  if (normalized === 'pints') return { dimension: 'volume', factor: 473.176 };
  if (normalized === 'quarts') return { dimension: 'volume', factor: 946.353 };
  if (normalized === 'gallons') return { dimension: 'volume', factor: 3785.41 };
  if (normalized === 'mg') return { dimension: 'weight', factor: 0.001 };
  if (normalized === 'g') return { dimension: 'weight', factor: 1 };
  if (normalized === 'kg') return { dimension: 'weight', factor: 1000 };
  if (normalized === 'oz') return { dimension: 'weight', factor: 28.3495 };
  if (normalized === 'lb') return { dimension: 'weight', factor: 453.592 };
  return null;
}

function isCommonUnit(unit: string) {
  return COMMON_UNITS.some((option) => normalizeUnit(option) === normalizeUnit(unit));
}

function suggestedUnitsFor(name: string) {
  const normalized = name.toLowerCase();
  if (/\b(milk|juice|water|broth|cream|drink|soda)\b/.test(normalized)) return ['cartons', 'bottles', 'L', 'ml'];
  if (/\b(egg|eggs)\b/.test(normalized)) return ['eggs', 'cartons', 'dozen', 'pcs'];
  if (/\bbutter\b/.test(normalized)) return ['sticks', 'boxes', 'packs', 'lb', 'oz', 'g', 'tbsp'];
  if (/\bcheese\b/.test(normalized)) return ['packs', 'boxes', 'lb', 'oz', 'g', 'cups'];
  if (/\b(flour|sugar|rice|oats|salt)\b/.test(normalized)) return ['bags', 'lb', 'oz', 'g', 'kg', 'cups'];
  if (/\b(oil|vinegar|sauce)\b/.test(normalized)) return ['ml', 'L', 'tbsp', 'bottles'];
  if (/\b(bread|loaf)\b/.test(normalized)) return ['loaves', 'slices', 'pcs'];
  if (/\b(avocado|avocados)\b/.test(normalized)) return ['avocados', 'pcs', 'bags'];
  if (/\b(apple|apples|banana|bananas|tomato|tomatoes|lemon|lemons)\b/.test(normalized)) return ['pcs', 'bags', 'kg'];
  return ['pcs', 'g', 'ml', 'cups'];
}

// Units for how much a recipe NEEDS, as opposed to suggestedUnitsFor above,
// which is about how an item is packaged/stored in the pantry (bags, cartons).
function suggestedRecipeUnitsFor(name: string) {
  const normalized = name.toLowerCase();
  if (/\b(egg|eggs)\b/.test(normalized)) return ['eggs', 'pcs'];
  if (/\bbutter\b/.test(normalized)) return ['tbsp', 'cups', 'sticks', 'g', 'oz'];
  if (/\b(salt|baking powder|baking soda|vanilla|extract|cinnamon|nutmeg|paprika|cumin|oregano|basil|thyme|yeast)\b/.test(normalized)) return ['tsp', 'tbsp', 'g'];
  if (/\b(milk|cream|juice|broth|stock|water|buttermilk|yogurt)\b/.test(normalized)) return ['cups', 'ml', 'tbsp', 'fl oz', 'L'];
  if (/\b(flour|sugar|cocoa|cornstarch|oats|rice|breadcrumbs|powdered)\b/.test(normalized)) return ['cups', 'tbsp', 'tsp', 'g', 'oz'];
  if (/\b(oil|vinegar|sauce|honey|syrup|molasses)\b/.test(normalized)) return ['tbsp', 'cups', 'tsp', 'ml'];
  if (/\bcheese\b/.test(normalized)) return ['cups', 'oz', 'g', 'tbsp'];
  if (/\bgarlic\b/.test(normalized)) return ['cloves', 'tsp', 'pcs'];
  if (/\b(bread|loaf)\b/.test(normalized)) return ['slices', 'cups', 'pcs'];
  if (/\b(onion|apple|banana|tomato|lemon|lime|avocado|potato|carrot|pepper)\b/.test(normalized)) return ['pcs', 'cups', 'g', 'oz'];
  return ['cups', 'tbsp', 'tsp', 'g', 'oz', 'pcs'];
}

// Typical package sizes, used only when no size is entered or in the name,
// so e.g. 1 box of baking soda can still be compared with teaspoons needed.
// These are estimates; entering the real size always overrides them.
function estimatedPackageSize(name: string | undefined, stockUnit: string | undefined) {
  if (!name || !stockUnit) return null;
  const family = getUnitMeasure(stockUnit)?.family;
  if (!family) return null;
  const normalized = normalizeIngredientName(name);
  const rules: [RegExp, string[], number, string][] = [
    [/\bbaking soda\b/, ['boxes', 'cans', 'tubs', 'bags'], 16, 'oz'],
    [/\bbaking powder\b/, ['cans', 'boxes', 'tubs'], 8, 'oz'],
    [/\bbrown sugar\b|\bpowdered sugar\b/, ['bags', 'boxes'], 2, 'lb'],
    [/\bsugar\b/, ['bags'], 4, 'lb'],
    [/\bflour\b/, ['bags'], 5, 'lb'],
    [/\bsalt\b/, ['tubs', 'boxes', 'cans'], 26, 'oz'],
    [/\bcornstarch\b/, ['boxes', 'tubs'], 16, 'oz'],
    [/\bcocoa\b/, ['cans', 'tubs', 'boxes'], 8, 'oz'],
    [/\boats?\b/, ['tubs', 'boxes', 'cans'], 18, 'oz'],
    [/\brice\b/, ['bags', 'boxes'], 2, 'lb'],
    [/\bpasta|spaghetti|penne|macaroni|noodles?\b/, ['boxes', 'bags'], 16, 'oz'],
    [/\bcoffee\b/, ['bags', 'cans', 'tubs'], 12, 'oz'],
    [/\bchocolate chips?\b/, ['bags'], 12, 'oz'],
    [/\bcream cheese\b/, ['packs', 'boxes', 'tubs'], 8, 'oz'],
    [/\bcheese\b/, ['packs', 'bags', 'blocks'], 8, 'oz'],
    [/\bbutter\b/, ['boxes', 'packs'], 16, 'oz'],
    [/\beggs?\b/, ['cartons'], 12, 'eggs'],
    [/\byeast\b/, ['packs', 'packets'], 0.25, 'oz'],
    [/\bcereal\b/, ['boxes'], 18, 'oz'],
    [/\b(?:almonds?|walnuts?|pecans?|cashews?|peanuts?|nuts?)\b/, ['bags', 'jars', 'cans'], 16, 'oz'],
    [/\braisins?\b/, ['boxes', 'bags', 'tubs'], 12, 'oz'],
    [/\bhoney\b/, ['bottles', 'jars'], 12, 'oz'],
    [/\bmaple syrup\b/, ['bottles'], 12, 'fl oz'],
    [/\bvanilla\b/, ['bottles'], 2, 'fl oz'],
    [/\bolive oil\b|\boil\b/, ['bottles'], 16.9, 'fl oz'],
  ];
  const rule = rules.find(([pattern, families]) => pattern.test(normalized) && families.includes(family));
  if (!rule) return null;
  const unit = normalizeUnit(rule[3]);
  const measure = getUnitMeasure(unit);
  return measure ? { amount: rule[2], unit: displayUnitLabel(unit), measure, estimated: true } : null;
}

function parsePackageSize(size: string | undefined, name?: string, stockUnit?: string, allowEstimated = true) {
  const unitPattern = '(fl\\s?oz|ml|millilit(?:er|re)s?|l|lit(?:er|re)s?|g|grams?|kg|kilograms?|mg|milligrams?|oz|ounces?|lb|lbs?|pounds?|cups?|tsp|tbsp|pints?|quarts?|gallons?|pcs?|pieces?|eggs?|dozen)';
  // Prefer the size field ("5 lb", "5lb bag"), but also find a size written
  // into the item name, e.g. "Giant 5lb all purpose flour" or "5 lb bag of flour".
  const candidates = [size, name].filter(Boolean) as string[];
  let match: RegExpMatchArray | null = null;
  for (const candidate of candidates) {
    match =
      candidate.trim().match(new RegExp(`^(\\d+(?:\\.\\d+)?)\\s*-?\\s*${unitPattern}(?:\\s+(?:bag|bags|box|boxes|package|packages|pack|packs))?$`, 'i')) ??
      candidate.match(new RegExp(`\\b(\\d+(?:\\.\\d+)?)\\s*-?\\s*${unitPattern}\\b`, 'i'));
    if (match) break;
  }
  if (!match) {
    // A bare number in the size field for a carton of eggs means that many
    // eggs per carton, e.g. Contents "18" on an 18-count carton.
    const bare = size?.trim().match(/^(\d+(?:\.\d+)?)$/);
    if (bare && (normalizeUnit(stockUnit ?? '') === 'cartons' || /\beggs?\b/i.test(name ?? ''))) {
      return { amount: Number(bare[1]), unit: 'eggs', measure: { dimension: 'count' as const, factor: 1, family: 'eggs' }, estimated: false };
    }
    return allowEstimated ? estimatedPackageSize(name, stockUnit) : null;
  }
  const unit = normalizeUnit(match[2]);
  const measure = getUnitMeasure(unit);
  const displayUnit = displayUnitLabel(unit);
  return measure ? { amount: Number(match[1]), unit: displayUnit, measure, estimated: false } : null;
}

function formatAmount(amount: number) {
  return Number(amount.toFixed(2)).toString();
}

// Shopping quantities round UP to the nearest half, so the list never
// shows long trailing decimals or less than the recipe actually needs.
function roundShoppingQuantity(amount: number) {
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  return Math.ceil(amount * 2) / 2;
}

function gramsPerCupForIngredient(name: string) {
  const normalized = normalizeIngredientName(name);
  // Ordered most-specific first. Values are standard kitchen references
  // (grams in 1 cup); the final fallback is water-like density so any
  // ingredient can at least be compared between weight and volume.
  const table: [RegExp, number][] = [
    [/\bbaking soda\b/, 230],
    [/\bbaking powder\b/, 192],
    [/\byeast\b/, 150],
    [/\bkosher salt\b/, 144],
    [/\b(?:sea )?salt\b/, 288],
    [/\bgarlic powder\b/, 155],
    [/\bonion powder\b/, 115],
    [/\bcinnamon\b/, 132],
    [/\bpaprika\b/, 110],
    [/\bcumin\b/, 100],
    [/\bchili powder\b/, 120],
    [/\bblack pepper\b/, 110],
    [/\bcayenne\b/, 88],
    [/\bnutmeg\b/, 112],
    [/\bginger\b/, 96],
    [/\bturmeric\b/, 144],
    [/\bcurry powder\b/, 96],
    [/\boregano\b/, 48],
    [/\bthyme\b/, 68],
    [/\bbasil\b/, 33],
    [/\bitalian seasoning\b/, 48],
    [/\bvanilla\b/, 208],
    [/\bbrown sugar\b/, 220],
    [/\bpowdered sugar\b/, 120],
    [/\bsugar\b/, 200],
    [/\bbread flour\b/, 127],
    [/\bcake flour\b/, 114],
    [/\bwhole wheat flour\b/, 113],
    [/\balmond flour\b/, 96],
    [/\bcoconut flour\b/, 128],
    [/\bflour\b/, 120],
    [/\bcornmeal\b/, 138],
    [/\bcocoa\b/, 86],
    [/\bcornstarch\b/, 128],
    [/\bpanko\b/, 60],
    [/\bbreadcrumbs?\b/, 108],
    [/\boats?\b/, 90],
    [/\bquinoa\b/, 170],
    [/\bcouscous\b/, 173],
    [/\bbulgur\b/, 140],
    [/\brice\b/, 185],
    [/\blentils?\b/, 192],
    [/\bchickpeas?\b/, 164],
    [/\bbeans?\b/, 172],
    [/\bpeas?\b/, 145],
    [/\bcorn\b/, 145],
    [/\bchocolate chips?\b/, 170],
    [/\bcoconut\b/, 85],
    [/\braisins?\b/, 145],
    [/\bsesame seeds?\b/, 144],
    [/\bchia\b/, 170],
    [/\bflax\b/, 168],
    [/\bsunflower seeds?\b/, 140],
    [/\bpumpkin seeds?\b/, 129],
    [/\b(?:almonds?|walnuts?|pecans?|cashews?|peanuts?|nuts?)\b/, 120],
    [/\bcoffee\b/, 85],
    [/\bpowdered milk\b/, 68],
    [/\bcondensed milk\b/, 306],
    [/\bevaporated milk\b/, 252],
    [/\bbuttermilk\b/, 245],
    [/\bmilk\b/, 245],
    [/\bheavy cream\b/, 240],
    [/\bhalf and half\b/, 242],
    [/\bsour cream\b/, 230],
    [/\bcream cheese\b/, 232],
    [/\bricotta\b/, 246],
    [/\bcottage cheese\b/, 226],
    [/\bparmesan\b/, 100],
    [/\bfeta\b/, 150],
    [/\bcheese\b/, 113],
    [/\byogurt\b/, 245],
    [/\bpeanut butter\b/, 258],
    [/\bbutter\b/, 227],
    [/\bshortening\b|\blard\b/, 205],
    [/\boil\b/, 218],
    [/\bhoney\b/, 340],
    [/\bmaple syrup\b/, 315],
    [/\bmolasses\b/, 328],
    [/\bcorn syrup\b/, 328],
    [/\bagave\b/, 330],
    [/\bjam\b|\bjelly\b/, 320],
    [/\bketchup\b/, 240],
    [/\bmayonnaise\b|\bmayo\b/, 220],
    [/\bmustard\b/, 250],
    [/\bsoy sauce\b/, 255],
    [/\bvinegar\b/, 239],
    [/\blemon juice\b|\blime juice\b/, 244],
    [/\bjuice\b/, 248],
    [/\bbroth\b|\bstock\b/, 240],
    [/\bwater\b/, 236],
    [/\bonions?\b/, 160],
    [/\bapples?\b/, 125],
    [/\bbananas?\b/, 225],
    [/\bavocados?\b/, 230],
    [/\bpotatoes?\b/, 150],
    [/\bcarrots?\b/, 110],
    [/\bbell peppers?\b/, 149],
    [/\btomatoes?\b/, 180],
    [/\bcelery\b/, 100],
    [/\bcucumbers?\b/, 133],
    [/\bzucchini\b/, 124],
    [/\bmushrooms?\b/, 70],
    [/\bspinach\b/, 30],
    [/\blettuce\b/, 47],
    [/\bkale\b/, 67],
    [/\bbroccoli\b/, 91],
    [/\bcauliflower\b/, 107],
  ];
  return table.find(([pattern]) => pattern.test(normalized))?.[1] ?? 240;
}

// Approximate grams in one countable piece, so e.g. 2 eggs or 3 garlic
// cloves can be compared with grams/cups, and the reverse.
function gramsPerCountForIngredient(name: string, family: string | undefined) {
  const normalized = normalizeIngredientName(name);
  if (/\beggs?\b/.test(normalized) && (family === 'eggs' || family === 'pcs')) return 50;
  if (/\bgarlic\b/.test(normalized) && family === 'cloves') return 5;
  if (/\bgarlic\b/.test(normalized) && family === 'pcs') return 50;
  if (family === 'slices' && /\bbread\b/.test(normalized)) return 25;
  if (family === 'slices' && /\bcheese\b/.test(normalized)) return 21;
  if (family === 'slices' && /\bbacon\b/.test(normalized)) return 28;
  if (family !== 'pcs') return null;
  const table: [RegExp, number][] = [
    [/\blemons?\b/, 100],
    [/\blimes?\b/, 67],
    [/\bonions?\b/, 110],
    [/\bapples?\b/, 182],
    [/\bbananas?\b/, 118],
    [/\boranges?\b/, 131],
    [/\bpeaches?\b/, 150],
    [/\bpears?\b/, 178],
    [/\bavocados?\b/, 150],
    [/\bpotatoes?\b/, 150],
    [/\bsweet potatoes?\b/, 130],
    [/\bcarrots?\b/, 61],
    [/\bbell peppers?\b/, 119],
    [/\btomatoes?\b/, 123],
    [/\bcucumbers?\b/, 201],
    [/\bzucchini\b/, 196],
    [/\btortillas?\b/, 45],
  ];
  return table.find(([pattern]) => pattern.test(normalized))?.[1] ?? null;
}

function convertMeasureAmount(amount: number, from: UnitMeasure, to: UnitMeasure, ingredientName: string) {
  // A stick of butter is 1/2 cup / 8 tbsp / about 113 g, so recipes asking
  // for cups or tbsp can be checked against sticks in the pantry (and back).
  if (/\bbutter\b/.test(normalizeIngredientName(ingredientName))) {
    const stickMl = 118.294;
    const stickGrams = 113.4;
    if (from.dimension === 'count' && from.family === 'sticks' && to.dimension === 'volume') {
      return (amount * stickMl) / to.factor;
    }
    if (from.dimension === 'volume' && to.dimension === 'count' && to.family === 'sticks') {
      return (amount * from.factor) / stickMl;
    }
    if (from.dimension === 'count' && from.family === 'sticks' && to.dimension === 'weight') {
      return (amount * stickGrams) / to.factor;
    }
    if (from.dimension === 'weight' && to.dimension === 'count' && to.family === 'sticks') {
      return (amount * from.factor) / stickGrams;
    }
  }
  if (from.dimension === to.dimension) {
    if (from.dimension === 'count' && !measuresCompatible(from, to)) return null;
    return (amount * from.factor) / to.factor;
  }

  // Countable pieces (eggs, cloves, slices, whole produce) <-> weight/volume
  if (from.dimension === 'count' || to.dimension === 'count') {
    const countMeasure = from.dimension === 'count' ? from : to;
    const gramsPerCount = gramsPerCountForIngredient(ingredientName, countMeasure.family);
    if (!gramsPerCount) return null;
    const gramsPerCup = gramsPerCupForIngredient(ingredientName);
    if (from.dimension === 'count') {
      const grams = amount * from.factor * gramsPerCount;
      return to.dimension === 'weight'
        ? grams / to.factor
        : (grams / gramsPerCup * 236.588) / to.factor;
    }
    const grams = to.dimension === 'count' && from.dimension === 'weight'
      ? amount * from.factor
      : (amount * from.factor) / 236.588 * gramsPerCup;
    return grams / gramsPerCount / to.factor;
  }

  const gramsPerCup = gramsPerCupForIngredient(ingredientName);
  const millilitersPerCup = 236.588;
  if (from.dimension === 'weight' && to.dimension === 'volume') {
    return ((amount * from.factor) / gramsPerCup * millilitersPerCup) / to.factor;
  }
  if (from.dimension === 'volume' && to.dimension === 'weight') {
    return ((amount * from.factor) / millilitersPerCup * gramsPerCup) / to.factor;
  }
  return null;
}

function shoppingDisplayName(name: string) {
  const normalized = normalizeIngredientName(name);
  if (!normalized) return name;
  return normalized.charAt(0).toUpperCase() + normalized.slice(1);
}

function convertShoppingQuantity(quantity: number, fromUnit: string, toUnit: string, ingredientName: string) {
  if (normalizeUnit(fromUnit) === normalizeUnit(toUnit)) return quantity;
  const from = getUnitMeasure(fromUnit);
  const to = getUnitMeasure(toUnit);
  if (!from || !to) return null;
  return convertMeasureAmount(quantity, from, to, ingredientName);
}

// Combine shopping entries for the same ingredient across recipes.
// Names only need to match loosely (salted vs unsalted butter, brand
// name vs none) via ingredientNamesMatch, and quantities are converted
// into the first entry's unit before totaling.
function mergeShoppingEntries(entries: ShoppingEntry[]): ShoppingEntry[] {
  const merged: ShoppingEntry[] = [];
  for (const entry of entries) {
    const contributions: Record<string, ShoppingContribution> = entry.contributions ?? {
      [entry.id]: {
        quantity: entry.quantity,
        unit: entry.unit,
        recipeName: entry.recipeName,
        kind: entry.kind,
      },
    };
    const group = merged.find(
      (candidate) =>
        ingredientNamesMatch(candidate.ingredientName, entry.ingredientName) &&
        convertShoppingQuantity(entry.quantity, entry.unit, candidate.unit, entry.ingredientName) !== null,
    );
    if (!group) {
      merged.push({
        ...entry,
        ingredientName: shoppingDisplayName(entry.ingredientName),
        sources: entry.sources ?? [entry.recipeName],
        contributions,
      });
      continue;
    }
    group.contributions = { ...(group.contributions ?? {}) };
    for (const [key, contribution] of Object.entries(contributions)) {
      const existing = group.contributions[key];
      if (!existing) {
        group.contributions[key] = contribution;
      } else {
        const converted = convertShoppingQuantity(
          contribution.quantity, contribution.unit, existing.unit, entry.ingredientName,
        );
        group.contributions[key] = {
          ...existing,
          quantity: Math.max(existing.quantity, converted ?? contribution.quantity),
        };
      }
    }
    group.sources = [...new Set([...(group.sources ?? [group.recipeName]), ...(entry.sources ?? [entry.recipeName])])];
    group.recipeName = group.sources.join(', ');
    group.checked = group.checked && entry.checked;
    if (entry.kind === 'missing') group.kind = 'missing';
  }
  for (const group of merged) {
    let total = 0;
    for (const contribution of Object.values(group.contributions ?? {})) {
      const converted = convertShoppingQuantity(
        contribution.quantity, contribution.unit, group.unit, group.ingredientName,
      );
      if (converted !== null) total += converted;
    }
    group.quantity = roundShoppingQuantity(total);
  }
  return merged.filter((entry) => entry.quantity > 0);
}

function pantryAmountInUnit(item: PantryItem, targetUnit: string) {
  const target = getUnitMeasure(targetUnit);
  if (!target) {
    return normalizeUnit(item.unit) === normalizeUnit(targetUnit) ? item.quantity : null;
  }
  const stockUnit = getUnitMeasure(item.unit);
  const packageSize = parsePackageSize(item.size, item.name, item.unit);
  const usePackageSize = Boolean(stockUnit && stockUnit.dimension === 'count' && packageSize);
  const stockMeasure = usePackageSize ? packageSize!.measure : stockUnit;
  if (!stockMeasure) return null;
  const perStockUnit = usePackageSize ? packageSize!.amount : 1;
  const converted = convertMeasureAmount(item.quantity * perStockUnit, stockMeasure, target, item.name);
  return converted === null && !usePackageSize && !stockUnit
    ? (normalizeUnit(item.unit) === normalizeUnit(targetUnit) ? item.quantity : null)
    : converted;
}

function measuresCompatible(first: UnitMeasure, second: UnitMeasure) {
  return first.dimension === second.dimension &&
    (first.dimension !== 'count' || first.family === second.family || first.family === 'pcs' || second.family === 'pcs');
}

function ingredientAmountInStockUnits(item: PantryItem, amount: number, ingredientUnit: string) {
  const ingredientMeasure = getUnitMeasure(ingredientUnit);
  if (!ingredientMeasure) {
    return normalizeUnit(item.unit) === normalizeUnit(ingredientUnit) ? amount : null;
  }
  const stockUnit = getUnitMeasure(item.unit);
  const packageSize = parsePackageSize(item.size, item.name, item.unit, false);
  const usePackageSize = Boolean(stockUnit && stockUnit.dimension === 'count' && packageSize);
  const stockMeasure = usePackageSize ? packageSize!.measure : stockUnit;
  if (!stockMeasure) return null;
  const converted = convertMeasureAmount(amount, ingredientMeasure, stockMeasure, item.name);
  if (converted === null) return null;
  return usePackageSize ? converted / packageSize!.amount : converted;
}

function displayInventoryQuantity(item: PantryItem) {
  const stockUnit = getUnitMeasure(item.unit);
  const packageSize = parsePackageSize(item.size, item.name, item.unit);
  const partialPackage = Math.abs(item.quantity - Math.round(item.quantity)) > 0.001;
  if ((!stockUnit || stockUnit.dimension === 'count') && partialPackage && packageSize && packageSize.measure.dimension !== 'count') {
    return {
      quantity: formatAmount(item.quantity * packageSize.amount),
      unit: packageSize.unit,
    };
  }
  return { quantity: formatAmount(item.quantity), unit: item.unit };
}

function packageContentsOnHand(quantity: string, unit: string, size: string, name?: string) {
  const stockUnit = getUnitMeasure(unit);
  const packageSize = parsePackageSize(size, name, unit);
  const packageCount = parseAmount(quantity);
  if ((stockUnit && stockUnit.dimension !== 'count') || !packageSize || !Number.isFinite(packageCount) || packageCount <= 0) {
    return null;
  }
  return { amount: packageCount * packageSize.amount, unit: packageSize.unit, estimated: packageSize.estimated };
}

function UnitSelector({
  value,
  onChange,
  suggested,
}: {
  value: string;
  onChange: (unit: string) => void;
  suggested: string[];
}) {
  const options = [...new Set(suggested)];
  return (
    <View style={styles.unitPicker}>
      <Text style={styles.unitPickerLabel}>Suggested units</Text>
      <View style={styles.unitChoices}>
        {options.map((option) => (
          <Pressable
            key={option}
            style={[styles.unitChip, normalizeUnit(value) === normalizeUnit(option) && styles.unitChipActive]}
            onPress={() => onChange(option)}
          >
            <Text style={[styles.unitChipText, normalizeUnit(value) === normalizeUnit(option) && styles.unitChipTextActive]}>{option}</Text>
          </Pressable>
        ))}
        <Pressable
          style={[styles.unitChip, !isCommonUnit(value) && styles.unitChipActive]}
          onPress={() => onChange('')}
        >
          <Text style={[styles.unitChipText, !isCommonUnit(value) && styles.unitChipTextActive]}>Custom</Text>
        </Pressable>
      </View>
      <Text style={styles.unitPickerLabel}>All common units</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.allUnits}>
        {COMMON_UNITS.map((option) => (
          <Pressable
            key={option}
            style={[styles.unitChip, normalizeUnit(value) === normalizeUnit(option) && styles.unitChipActive]}
            onPress={() => onChange(option)}
          >
            <Text style={[styles.unitChipText, normalizeUnit(value) === normalizeUnit(option) && styles.unitChipTextActive]}>{option}</Text>
          </Pressable>
        ))}
      </ScrollView>
      {!isCommonUnit(value) && (
        <TextInput
          value={value}
          onChangeText={onChange}
          placeholder="Enter a custom unit"
          placeholderTextColor="#A2A298"
          style={styles.field}
        />
      )}
    </View>
  );
}

function App() {
  const [items, setItems] = useState<PantryItem[]>([]);
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [shoppingEntries, setShoppingEntries] = useState<ShoppingEntry[]>([]);
  const [restoreMessage, setRestoreMessage] = useState('');
  const [recipeMessage, setRecipeMessage] = useState('');
  const [pasteBackupVisible, setPasteBackupVisible] = useState(false);
  const [pasteBackupText, setPasteBackupText] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [search, setSearch] = useState('');
  const [activeCategory, setActiveCategory] = useState<'All' | Category>('All');
  const [activeTab, setActiveTab] = useState<'Inventory' | 'Recipes' | 'Shopping'>('Inventory');
  const [modalVisible, setModalVisible] = useState(false);
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [confirmRemoveItemId, setConfirmRemoveItemId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [unit, setUnit] = useState('pcs');
  const [unitTouched, setUnitTouched] = useState(false);
  const [size, setSize] = useState('');
  const [barcode, setBarcode] = useState('');
  const [category, setCategory] = useState<Category>('Pantry');
  const [expiry, setExpiry] = useState('');
  const [scannerVisible, setScannerVisible] = useState(false);
  const [lookupLoading, setLookupLoading] = useState(false);
  const [recipeModalVisible, setRecipeModalVisible] = useState(false);
  const [editingRecipeId, setEditingRecipeId] = useState<string | null>(null);
  const [recipeName, setRecipeName] = useState('');
  const [recipeServings, setRecipeServings] = useState('2');
  const [recipeInstructions, setRecipeInstructions] = useState('');
  const [draftIngredients, setDraftIngredients] = useState<DraftIngredient[]>([]);
  const [draftIngredientName, setDraftIngredientName] = useState('');
  const [draftIngredientAmount, setDraftIngredientAmount] = useState('1');
  const [draftIngredientUnit, setDraftIngredientUnit] = useState('cups');
  const [draftUnitTouched, setDraftUnitTouched] = useState(false);
  const [editingDraftIngredientId, setEditingDraftIngredientId] = useState<string | null>(null);
  const [recipeImportText, setRecipeImportText] = useState('');
  const [recipeImportUrl, setRecipeImportUrl] = useState('');
  const [recipeImportLoading, setRecipeImportLoading] = useState(false);
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();
  const scanInProgress = React.useRef(false);

  useEffect(() => {
    Promise.all([
      AsyncStorage.getItem(STORAGE_KEY),
      AsyncStorage.getItem(RECIPES_STORAGE_KEY),
      AsyncStorage.getItem(SHOPPING_STORAGE_KEY),
    ])
      .then(([storedItems, storedRecipes, storedShopping]) => {
        if (storedItems) {
          const savedItems: PantryItem[] = JSON.parse(storedItems);
          const isStoredSample =
            savedItems.length === starterItems.length &&
            savedItems.every(
              (item, index) => item.id === starterItems[index].id && item.name === starterItems[index].name,
            );
          if (isStoredSample) {
            // Sample data seeded by an older version into a cleared browser.
            // Drop it instead of presenting it as the user's real list.
            setItems([]);
          } else {
            setItems(
              savedItems.map((item) => {
                const normalizedName = normalizeIngredientName(item.name);
                if (normalizeUnit(item.unit) !== 'pcs' && normalizeUnit(item.unit) !== 'pc') return item;
                if (normalizedName === 'egg') return { ...item, unit: 'eggs' };
                if (normalizedName === 'avocado') return { ...item, unit: 'avocados' };
                return item;
              }),
            );
          }
        }
        if (storedRecipes) setRecipes(JSON.parse(storedRecipes));
        if (storedShopping) setShoppingEntries(mergeShoppingEntries(JSON.parse(storedShopping)));
      })
      .catch(() => Alert.alert('Storage unavailable', 'Saved pantry and recipe data could not be loaded.'))
      .finally(() => setLoaded(true));
  }, []);

  useEffect(() => {
    if (!loaded) return;
    AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(items)).catch(() =>
      Alert.alert('Save failed', 'Pantry changes could not be saved on this device.'),
    );
  }, [items, loaded]);

  useEffect(() => {
    if (!loaded) return;
    AsyncStorage.setItem(RECIPES_STORAGE_KEY, JSON.stringify(recipes)).catch(() =>
      Alert.alert('Save failed', 'Recipe changes could not be saved on this device.'),
    );
  }, [recipes, loaded]);

  useEffect(() => {
    if (!loaded) return;
    AsyncStorage.setItem(SHOPPING_STORAGE_KEY, JSON.stringify(shoppingEntries)).catch(() =>
      Alert.alert('Save failed', 'Shopping list changes could not be saved on this device.'),
    );
  }, [shoppingEntries, loaded]);

  const filteredItems = useMemo(() => {
    const query = search.trim().toLowerCase();
    return items.filter((item) => {
      const categoryMatches = activeCategory === 'All' || item.category === activeCategory;
      const searchMatches = !query || item.name.toLowerCase().includes(query);
      return categoryMatches && searchMatches;
    });
  }, [items, search, activeCategory]);

  const expiringSoon = items.filter((item) => item.expiry && daysUntil(item.expiry) >= 0 && daysUntil(item.expiry) <= 7).length;

  const changeQuantity = (id: string, delta: number) => {
    setItems((current) =>
      current
        .map((item) => (item.id === id ? { ...item, quantity: Math.max(0, item.quantity + delta) } : item))
        .filter((item) => item.quantity > 0),
    );
  };

  const changeItemName = (value: string) => {
    setName(value);
    if (!unitTouched) setUnit(suggestedUnitsFor(value)[0]);
  };

  const changeDraftIngredientName = (value: string) => {
    setDraftIngredientName(value);
    if (!draftUnitTouched) setDraftIngredientUnit(suggestedRecipeUnitsFor(value)[0]);
  };

  const changeDraftIngredientUnit = (value: string) => {
    setDraftIngredientUnit(value);
    setDraftUnitTouched(true);
  };

  const addItem = () => {
    const cleanName = name.trim();
    if (!cleanName) {
      Alert.alert('Item name required', 'Enter a name for the pantry item.');
      return;
    }
    const nextQuantity = parseAmount(quantity.trim());
    if (!Number.isFinite(nextQuantity) || nextQuantity <= 0) {
      Alert.alert('Quantity required', 'Enter a quantity greater than 0.');
      return;
    }
    const updatedItem: PantryItem = {
        id: editingItemId ?? `${Date.now()}`,
        name: cleanName,
        quantity: nextQuantity,
        unit: unit.trim() || 'pcs',
        size: size.trim() || undefined,
        barcode: barcode.trim() || undefined,
        category,
        expiry,
        emoji: categoryIcons[category],
      };
    setItems((current) =>
      editingItemId
        ? current.map((item) => (item.id === editingItemId ? updatedItem : item))
        : [...current, updatedItem],
    );
    setName('');
    setQuantity('1');
    setUnit('pcs');
    setUnitTouched(false);
    setSize('');
    setBarcode('');
    setEditingItemId(null);
    setModalVisible(false);
  };

  const openAddItem = () => {
    setEditingItemId(null);
    setName('');
    setQuantity('1');
    setUnit('pcs');
    setUnitTouched(false);
    setSize('');
    setBarcode('');
    setCategory('Pantry');
    setExpiry('');
    setModalVisible(true);
  };

  const openEditItem = (item: PantryItem) => {
    setEditingItemId(item.id);
    setConfirmRemoveItemId(null);
    setName(item.name);
    setQuantity(`${item.quantity}`);
    setUnit(item.unit);
    setUnitTouched(true);
    setSize(item.size ?? '');
    setBarcode(item.barcode ?? '');
    setCategory(item.category);
    setExpiry(item.expiry);
    setModalVisible(true);
  };

  const openScanner = async () => {
    scanInProgress.current = false;
    if (!cameraPermission?.granted) {
      const permission = await requestCameraPermission();
      if (!permission.granted) {
        Alert.alert('Camera access needed', 'Allow camera access to scan product barcodes.');
        return;
      }
    }
    setScannerVisible(true);
  };

  const handleBarcodeScanned = async ({ data }: BarcodeScanningResult) => {
    if (scanInProgress.current) return;
    scanInProgress.current = true;
    setScannerVisible(false);
    setBarcode(data);
    setLookupLoading(true);

    try {
      const response = await fetch(
        `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(data)}.json?fields=product_name,product_name_en,quantity,brands`,
      );
      if (!response.ok) throw new Error(`Product lookup failed (${response.status}).`);

      const result: {
        status: number;
        product?: {
          product_name?: string;
          product_name_en?: string;
          quantity?: string;
          brands?: string;
        };
      } = await response.json();

      if (result.status !== 1 || !result.product) {
        Alert.alert('Barcode captured', `No product details found for ${data}. Enter the name and size manually.`);
        return;
      }

      const productName = result.product.product_name?.trim() || result.product.product_name_en?.trim();
      if (productName) setName(productName);
      if (result.product.quantity?.trim()) setSize(result.product.quantity.trim());
      if (result.product.brands?.trim() && productName) {
        setName(`${result.product.brands.trim()} ${productName}`);
      }
      setQuantity('1');
      setUnit('packs');
      setUnitTouched(true);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Product details could not be loaded.';
      Alert.alert('Barcode captured', `${message} The UPC is saved; enter the product name and size manually.`);
    } finally {
      setLookupLoading(false);
    }
  };

  const openAddRecipe = () => {
    setEditingRecipeId(null);
    setRecipeName('');
    setRecipeServings('2');
    setRecipeInstructions('');
    setDraftIngredients([]);
    setDraftIngredientName('');
    setDraftIngredientAmount('1');
    setDraftIngredientUnit('cups');
    setDraftUnitTouched(false);
    setEditingDraftIngredientId(null);
    setRecipeImportText('');
    setRecipeImportUrl('');
    setRecipeModalVisible(true);
  };

  const openEditRecipe = (recipe: Recipe) => {
    setEditingRecipeId(recipe.id);
    setRecipeName(recipe.name);
    setRecipeServings(`${recipe.servings}`);
    setRecipeInstructions(recipe.instructions);
    setDraftIngredients(
      recipe.ingredients.map((ingredient) => ({
        id: ingredient.id,
        name: ingredient.name,
        amount: `${ingredient.amount}`,
        unit: ingredient.unit,
      })),
    );
    setDraftIngredientName('');
    setDraftIngredientAmount('1');
    setDraftIngredientUnit('cups');
    setDraftUnitTouched(true);
    setEditingDraftIngredientId(null);
    setRecipeImportText('');
    setRecipeImportUrl(recipe.sourceUrl ?? '');
    setRecipeModalVisible(true);
  };

  const clearDraftIngredientForm = () => {
    setDraftIngredientName('');
    setDraftIngredientAmount('1');
    setDraftIngredientUnit('cups');
    setDraftUnitTouched(false);
    setEditingDraftIngredientId(null);
  };

  const startEditingDraftIngredient = (ingredient: DraftIngredient) => {
    setEditingDraftIngredientId(ingredient.id);
    setDraftIngredientName(ingredient.name);
    setDraftIngredientAmount(ingredient.amount);
    setDraftIngredientUnit(ingredient.unit);
    // Keep the ingredient's existing unit instead of auto-suggesting a new one
    // when its name is edited.
    setDraftUnitTouched(true);
  };

  const removeDraftIngredient = (id: string) => {
    setDraftIngredients((current) => current.filter((entry) => entry.id !== id));
    if (editingDraftIngredientId === id) clearDraftIngredientForm();
  };

  const addDraftIngredient = () => {
    const cleanName = draftIngredientName.trim();
    const amount = parseAmount(draftIngredientAmount.trim());
    if (!cleanName || !Number.isFinite(amount) || amount <= 0) {
      Alert.alert('Ingredient details needed', 'Enter an ingredient name and an amount greater than 0.');
      return;
    }
    const cleanUnit = draftIngredientUnit.trim() || 'pcs';
    if (editingDraftIngredientId) {
      setDraftIngredients((current) =>
        current.map((ingredient) =>
          ingredient.id === editingDraftIngredientId
            ? { ...ingredient, name: cleanName, amount: `${amount}`, unit: cleanUnit }
            : ingredient,
        ),
      );
      clearDraftIngredientForm();
      return;
    }
    setDraftIngredients((current) => {
      const existing = current.find(
        (ingredient) =>
          ingredientNamesMatch(ingredient.name, cleanName) &&
          normalizeIngredientName(ingredient.unit) === normalizeIngredientName(cleanUnit),
      );
      return existing
        ? current.map((ingredient) =>
            ingredient.id === existing.id
              ? { ...ingredient, amount: `${Number(ingredient.amount) + amount}` }
              : ingredient,
          )
        : [
            ...current,
            {
              id: `${Date.now()}-${current.length}`,
              name: cleanName,
              amount: `${amount}`,
              unit: cleanUnit,
            },
          ];
    });
    clearDraftIngredientForm();
  };

  const applyImportedRecipe = (text: string, sourceUrl = '') => {
    const imported = parseRecipeText(text);
    if (imported.ingredients.length === 0) {
      Alert.alert('No ingredients found', 'Paste the recipe text with an Ingredients section and try again.');
      return false;
    }
    if (imported.name) setRecipeName(imported.name);
    setRecipeServings(imported.servings);
    if (imported.instructions) setRecipeInstructions(imported.instructions);
    setDraftIngredients(
      imported.ingredients.map((ingredient, index) => ({
        id: `${Date.now()}-${index}`,
        name: ingredient.name,
        amount: `${ingredient.amount}`,
        unit: ingredient.unit,
      })),
    );
    setDraftUnitTouched(true);
    setEditingDraftIngredientId(null);
    if (sourceUrl) setRecipeImportUrl(sourceUrl);
    Alert.alert('Recipe imported', `Found ${imported.ingredients.length} ingredient${imported.ingredients.length === 1 ? '' : 's'}. Review the amounts before saving.`);
    return true;
  };

  const importRecipeText = () => {
    applyImportedRecipe(recipeImportText);
  };

  const importRecipeUrl = async () => {
    let url: URL;
    try {
      url = new URL(recipeImportUrl.trim());
    } catch {
      Alert.alert('Enter a valid URL', 'Paste a recipe webpage URL starting with https://.');
      return;
    }
    if (!['http:', 'https:'].includes(url.protocol)) {
      Alert.alert('Unsupported URL', 'Recipe links must use http or https.');
      return;
    }

    setRecipeImportLoading(true);
    try {
      const response = await fetch(url.toString());
      if (!response.ok) throw new Error(`The recipe page returned ${response.status}.`);
      const pageText = await response.text();
      applyImportedRecipe(pageText, url.toString());
    } catch (error) {
      const message = error instanceof Error ? error.message : 'The recipe page could not be loaded.';
      Alert.alert('Could not import recipe', `${message} Some websites block app imports; copy the recipe text and paste it above instead.`);
    } finally {
      setRecipeImportLoading(false);
    }
  };

  const saveRecipe = () => {
    if (editingDraftIngredientId) {
      Alert.alert('Ingredient edit not saved', 'Tap Update to save your ingredient change, or Cancel to discard it, then save the recipe.');
      return;
    }
    const cleanName = recipeName.trim();
    const servings = Number(recipeServings);
    const ingredients = draftIngredients.map((ingredient) => ({
      id: ingredient.id,
      name: ingredient.name.trim(),
      amount: Number(ingredient.amount),
      unit: ingredient.unit.trim() || 'pcs',
    }));
    if (!cleanName) {
      Alert.alert('Recipe name required', 'Enter a name for this recipe.');
      return;
    }
    if (!Number.isFinite(servings) || servings <= 0) {
      Alert.alert('Servings required', 'Enter a number of servings greater than 0.');
      return;
    }
    if (ingredients.length === 0 || ingredients.some((ingredient) => !ingredient.name || !Number.isFinite(ingredient.amount) || ingredient.amount <= 0)) {
      Alert.alert('Ingredients required', 'Add at least one ingredient with a valid amount.');
      return;
    }

    const savedRecipe: Recipe = {
      countTowardTotals: recipes.find((recipe) => recipe.id === editingRecipeId)?.countTowardTotals,
      id: editingRecipeId ?? `${Date.now()}`,
      name: cleanName,
      servings,
      instructions: recipeInstructions.trim(),
      ingredients,
      sourceUrl: recipeImportUrl.trim() || undefined,
    };
    setRecipes((current) =>
      editingRecipeId
        ? current.map((recipe) => (recipe.id === editingRecipeId ? savedRecipe : recipe))
        : [...current, savedRecipe],
    );
    setRecipeModalVisible(false);
  };

  const findPantryIngredients = (ingredient: RecipeIngredient) =>
    items
      .filter((item) => ingredientNamesMatch(item.name, ingredient.name))
      .sort((first, second) => {
        const firstCompatible = pantryAmountInUnit(first, ingredient.unit) !== null;
        const secondCompatible = pantryAmountInUnit(second, ingredient.unit) !== null;
        if (firstCompatible !== secondCompatible) return firstCompatible ? -1 : 1;
        const byExpiry = (first.expiry || '9999-12-31').localeCompare(second.expiry || '9999-12-31');
        if (byExpiry) return byExpiry;
        const firstExact = normalizeIngredientName(first.name) === normalizeIngredientName(ingredient.name);
        const secondExact = normalizeIngredientName(second.name) === normalizeIngredientName(ingredient.name);
        return Number(secondExact) - Number(firstExact);
      });

  const pantryTotalAmountInUnit = (ingredient: RecipeIngredient) => {
    const amounts = findPantryIngredients(ingredient)
      .map((item) => pantryAmountInUnit(item, ingredient.unit))
      .filter((amount): amount is number => amount !== null);
    return amounts.length ? amounts.reduce((total, amount) => total + amount, 0) : null;
  };

  const ingredientStatus = (ingredient: RecipeIngredient) => {
    const matchingItems = findPantryIngredients(ingredient);
    if (!matchingItems.length) return 'Not in pantry';
    const available = pantryTotalAmountInUnit(ingredient);
    if (available === null) return `In pantry · have ${matchingItems.map((item) => `${item.quantity} ${item.unit}`).join(', ')} (units can't be compared)`;
    const remaining = available - ingredient.amount;
    const approx = matchingItems.some(
      (item) => parsePackageSize(item.size, item.name, item.unit)?.estimated,
    ) ? '~' : '';
    return remaining >= 0
      ? `Have ${approx}${formatAmount(available)} ${ingredient.unit}`
      : `Need ${approx}${formatAmount(Math.abs(remaining))} more ${ingredient.unit}`;
  };

  const addMissingToShoppingList = (recipe: Recipe) => {
    let addedCount = 0;
    const additions: ShoppingEntry[] = [];
    for (const ingredient of recipe.ingredients) {
      const available = pantryTotalAmountInUnit(ingredient);
      // If it's in the pantry but the units can't be compared (e.g. recipe
      // wants cups, pantry has bags with no size), don't claim the full
      // amount is missing.
      if (available === null && findPantryIngredients(ingredient).length > 0) continue;
      const missing = roundShoppingQuantity(
        available === null
          ? ingredient.amount
          : Math.max(0, ingredient.amount - available),
      );
      if (missing <= 0) continue;
      addedCount += 1;
      const contributionId = `${recipe.id}:${ingredient.id}:missing`;
      additions.push({
        id: contributionId,
        recipeId: recipe.id,
        recipeName: recipe.name,
        ingredientName: ingredient.name,
        quantity: missing,
        unit: ingredient.unit,
        kind: 'missing',
        checked: false,
        sources: [recipe.name],
        contributions: {
          [contributionId]: {
            quantity: missing,
            unit: ingredient.unit,
            recipeName: recipe.name,
            kind: 'missing',
          },
        },
      });
    }
    setRecipes((current) =>
      current.map((entry) => (entry.id === recipe.id ? { ...entry, countTowardTotals: true } : entry)),
    );
    if (additions.length) {
      setShoppingEntries((current) =>
        mergeShoppingEntries([...current, ...additions]).map((entry) =>
          additions.some((addition) =>
            ingredientNamesMatch(entry.ingredientName, addition.ingredientName),
          )
            ? { ...entry, checked: false }
            : entry,
        ),
      );
    }
    Alert.alert(
      addedCount ? 'Shopping list updated' : 'You have what you need',
      addedCount
        ? `Added ${addedCount} missing ingredient${addedCount === 1 ? '' : 's'} for ${recipe.name}.`
        : `All matching ingredients for ${recipe.name} are in your pantry.`,
    );
  };

  // Once a recipe is baked/cooked it stays saved, but it stops counting
  // toward the shopping-list totals: drop this recipe's contributions
  // (missing and restock) so combined entries shrink to what the other
  // recipes still need.
  const clearRecipeFromShoppingList = (recipe: Recipe) => {
    const contributionIds = new Set(
      recipe.ingredients.flatMap((ingredient) => [
        `${recipe.id}:${ingredient.id}:missing`,
        `${recipe.id}:${ingredient.id}:restock`,
      ]),
    );
    setShoppingEntries((current) =>
      mergeShoppingEntries(
        current
          .map((entry) => {
            const contributions = Object.fromEntries(
              Object.entries(entry.contributions ?? {}).filter(
                ([key]) => !contributionIds.has(key),
              ),
            );
            const remaining = Object.values(contributions);
            return {
              ...entry,
              contributions,
              sources: [...new Set(remaining.map((c) => c.recipeName))],
              recipeName: [...new Set(remaining.map((c) => c.recipeName))].join(', '),
              kind: remaining.some((c) => c.kind === 'missing') ? 'missing' as const : 'restock' as const,
            };
          })
          .filter((entry) => Object.keys(entry.contributions ?? {}).length > 0),
      ),
    );
  };

  const recipeIsCounting = (recipe: Recipe) =>
    recipe.countTowardTotals ??
    shoppingEntries.some((entry) =>
      Object.keys(entry.contributions ?? {}).some((key) => key.startsWith(`${recipe.id}:`)),
    );

  const toggleRecipeCounting = (recipe: Recipe) => {
    if (recipeIsCounting(recipe)) {
      setRecipes((current) =>
        current.map((entry) => (entry.id === recipe.id ? { ...entry, countTowardTotals: false } : entry)),
      );
      clearRecipeFromShoppingList(recipe);
    setRecipes((current) =>
      current.map((entry) => (entry.id === recipe.id ? { ...entry, countTowardTotals: false } : entry)),
    );
      setRecipeMessage(`${recipe.name} no longer counts toward shopping-list totals. It stays saved.`);
    } else {
      addMissingToShoppingList(recipe);
      setRecipeMessage(`${recipe.name} now counts toward shopping-list totals.`);
    }
  };

  const cookRecipe = (recipe: Recipe) => {
    const usage = new Map<string, { amount: number; unit: string }>();
    let unchanged = 0;
    let short = 0;
    for (const ingredient of recipe.ingredients) {
      const matchingItems = findPantryIngredients(ingredient);
      let remaining = ingredient.amount;
      let comparable = false;
      for (const item of matchingItems) {
        const available = pantryAmountInUnit(item, ingredient.unit);
        if (available === null) continue;
        comparable = true;
        const amountToUse = Math.min(remaining, available);
        const stockAmount = ingredientAmountInStockUnits(item, amountToUse, ingredient.unit);
        if (stockAmount === null || amountToUse <= 0) continue;
        const currentUsage = usage.get(item.id);
        usage.set(item.id, {
          amount: (currentUsage?.amount ?? 0) + stockAmount,
          unit: item.unit,
        });
        remaining -= amountToUse;
        if (remaining <= 0.0001) break;
      }
      if (!comparable) {
        unchanged += 1;
      }
      else if (remaining > 0.0001) short += 1;
    }

    setItems((current) =>
      current
        .map((item) => {
          const used = usage.get(item.id);
          return used ? { ...item, quantity: Math.max(0, item.quantity - used.amount) } : item;
        })
        .filter((item) => item.quantity > 0),
    );
    clearRecipeFromShoppingList(recipe);
    const details = [
      unchanged ? `${unchanged} ingredient${unchanged === 1 ? '' : 's'} without a matching pantry item and unit were left unchanged.` : '',
      short ? ` Available stock was used for ${short} ingredient${short === 1 ? '' : 's'} that were short.` : '',
    ].filter(Boolean);
    const detail = details.length ? ` ${details.join(' ')}` : '';
    setRecipeMessage(`Baked/cooked ${recipe.name}: ingredients were taken out of your pantry counts, and the recipe no longer counts toward shopping-list totals. The recipe stays saved.${detail}`);
  };

  const removeItem = (item: PantryItem) => {
    // Two-tap in-app confirmation: Alert button callbacks do not run in
    // the web/home-screen version, so the first tap arms the button and
    // the second tap actually removes the item.
    if (confirmRemoveItemId !== item.id) {
      setConfirmRemoveItemId(item.id);
      return;
    }
    setItems((current) => current.filter((entry) => entry.id !== item.id));
    setModalVisible(false);
    setEditingItemId(null);
    setConfirmRemoveItemId(null);
  };

  const toggleShoppingEntry = (id: string) => {
    setShoppingEntries((current) =>
      current.map((entry) => entry.id === id ? { ...entry, checked: !entry.checked } : entry),
    );
  };

  const removeShoppingEntry = (id: string) => {
    setShoppingEntries((current) => current.filter((entry) => entry.id !== id));
  };

  const isSampleData =
    items.length === starterItems.length &&
    items.every((item, index) => item.id === starterItems[index].id && item.name === starterItems[index].name);

  const exportBackup = () => {
    const backup = JSON.stringify(
      { version: 1, exportedAt: new Date().toISOString(), items, recipes, shoppingEntries },
      null,
      2,
    );
    const webDocument = (globalThis as any).document;
    if (!webDocument) {
      Alert.alert('Backup unavailable', 'Export is available in the web version of the app.');
      return;
    }
    const blob = new (globalThis as any).Blob([backup], { type: 'application/json' });
    const url = (globalThis as any).URL.createObjectURL(blob);
    const link = webDocument.createElement('a');
    link.href = url;
    link.download = `pantry-backup-${new Date().toISOString().slice(0, 10)}.json`;
    webDocument.body.appendChild(link);
    link.click();
    link.remove();
    (globalThis as any).URL.revokeObjectURL(url);
  };

  const copyBackupSnapshot = async (recipesOnly = false) => {
    const backup = JSON.stringify({
      version: 1,
      exportedAt: new Date().toISOString(),
      items: recipesOnly ? [] : items,
      recipes,
      shoppingEntries: recipesOnly ? [] : shoppingEntries,
    });
    try {
      await (globalThis as any).navigator.clipboard.writeText(backup);
      setRestoreMessage(
        recipesOnly
          ? 'Recipes copied (ingredients and instructions, no pantry items). Whoever you send it to taps Paste backup in the app and pastes it in; it replaces their current list, so it is best for someone starting fresh.'
          : 'Snapshot copied. Send it to whoever you are sharing with; they open the app, tap Paste backup, paste it in, and tap Restore pasted backup. It replaces their current list with this snapshot.',
      );
    } catch {
      setPasteBackupText(backup);
      setPasteBackupVisible(true);
      setRestoreMessage('Copying was blocked, so the snapshot text is shown for manual copying.');
    }
  };

  const restoreBackupText = (text: string) => {
    const parsed = JSON.parse(text);
    if (!Array.isArray(parsed.items) || !Array.isArray(parsed.recipes)) {
      throw new Error('Not a pantry backup.');
    }
    setItems(parsed.items);
    setRecipes(parsed.recipes);
    setShoppingEntries(mergeShoppingEntries(Array.isArray(parsed.shoppingEntries) ? parsed.shoppingEntries : []));
    setRestoreMessage(
      `Backup restored: loaded ${parsed.items.length} items and ${parsed.recipes.length} recipes. Check the Recipes tab.`,
    );
  };

  const restorePastedBackup = () => {
    try {
      restoreBackupText(pasteBackupText.trim());
      setPasteBackupVisible(false);
      setPasteBackupText('');
    } catch (error) {
      setRestoreMessage(
        `Could not restore the pasted backup. ${error instanceof Error ? error.message : ''}`,
      );
      setPasteBackupVisible(false);
    }
  };

  const mergePastedRecipes = () => {
    try {
      const parsed = JSON.parse(pasteBackupText.trim());
      if (!Array.isArray(parsed.recipes)) throw new Error('Not a pantry backup.');
      const existingNames = new Set(recipes.map((recipe) => normalizeIngredientName(recipe.name)));
      const existingIds = new Set(recipes.map((recipe) => recipe.id));
      const incoming: Recipe[] = [];
      let skipped = 0;
      for (const recipe of parsed.recipes as Recipe[]) {
        if (!recipe?.name || !Array.isArray(recipe.ingredients)) { skipped += 1; continue; }
        if (existingNames.has(normalizeIngredientName(recipe.name))) { skipped += 1; continue; }
        existingNames.add(normalizeIngredientName(recipe.name));
        incoming.push({
          ...recipe,
          id: existingIds.has(recipe.id) ? `${recipe.id}-${Date.now()}-${incoming.length}` : recipe.id,
          countTowardTotals: false,
        });
      }
      if (incoming.length) setRecipes((current) => [...current, ...incoming]);
      setRestoreMessage(
        `Merged ${incoming.length} recipe${incoming.length === 1 ? '' : 's'} into your app${skipped ? ` (${skipped} skipped as duplicates or invalid)` : ''}. Your pantry items and shopping list were kept as they were.`,
      );
      setPasteBackupVisible(false);
      setPasteBackupText('');
    } catch (error) {
      setRestoreMessage(
        `Could not merge those recipes. ${error instanceof Error ? error.message : ''}`,
      );
      setPasteBackupVisible(false);
    }
  };

  const importBackup = () => {
    const webDocument = (globalThis as any).document;
    if (!webDocument) {
      Alert.alert('Restore unavailable', 'Import is available in the web version of the app.');
      return;
    }
    const input = webDocument.createElement('input');
    input.type = 'file';
    input.accept = '*/*';
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      try {
        restoreBackupText(await file.text());
      } catch (error) {
        setRestoreMessage(
          `Could not restore that file. ${error instanceof Error ? error.message : ''}`,
        );
      }
    };
    input.click();
  };

  const contentsRemaining = packageContentsOnHand(quantity, unit, size, name);

  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60000);
    return () => clearInterval(timer);
  }, []);
  const greeting =
    now.getHours() < 12 ? 'Good morning' : now.getHours() < 17 ? 'Good afternoon' : 'Good evening';

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.safe} edges={['top']}>
        <StatusBar style="dark" />
        <View style={styles.header}>
          <View>
            <Text style={styles.kicker}>MY PANTRY</Text>
            <Text style={styles.title}>{greeting}</Text>
          </View>
        </View>

        {activeTab === 'Inventory' ? (
          <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
            <View style={styles.summaryRow}>
              <View style={styles.summaryCard}>
                <Text style={styles.summaryIcon}>▦</Text>
                <Text style={styles.summaryValue}>{items.length}</Text>
                <Text style={styles.summaryLabel}>Items</Text>
              </View>
              <View style={[styles.summaryCard, styles.summaryCardWarm]}>
                <Text style={styles.summaryIcon}>◷</Text>
                <Text style={styles.summaryValue}>{expiringSoon}</Text>
                <Text style={styles.summaryLabel}>Expiring soon</Text>
              </View>
            </View>

            {isSampleData ? (
              <View style={styles.sampleBanner}>
                <Text style={styles.sampleBannerTitle}>This is the sample list</Text>
                <Text style={styles.sampleBannerText}>
                  Your saved data lives in this browser. If this is not your real list, check the browser or shortcut you normally open the app from before editing anything here.
                </Text>
                <Pressable style={styles.sampleBannerButton} onPress={() => setItems([])}>
                  <Text style={styles.sampleBannerButtonText}>Clear sample list</Text>
                </Pressable>
              </View>
            ) : null}

            {restoreMessage ? (
              <View style={styles.restoreBanner}>
                <Text style={styles.restoreBannerText}>{restoreMessage}</Text>
              </View>
            ) : null}
            <Text style={styles.versionText}>Version Dec 25, 2026 · fix 14</Text>
            <View style={styles.backupRow}>
              <Pressable style={styles.backupButton} onPress={exportBackup}>
                <Text style={styles.backupButtonText}>Export backup</Text>
              </Pressable>
              <Pressable style={styles.backupButton} onPress={importBackup}>
                <Text style={styles.backupButtonText}>Restore backup</Text>
              </Pressable>
              <Pressable style={styles.backupButton} onPress={() => setPasteBackupVisible(true)}>
                <Text style={styles.backupButtonText}>Paste backup</Text>
              </Pressable>
              <Pressable style={styles.backupButton} onPress={() => copyBackupSnapshot(false)}>
                <Text style={styles.backupButtonText}>Copy snapshot to share</Text>
              </Pressable>
              <Pressable style={styles.backupButton} onPress={() => copyBackupSnapshot(true)}>
                <Text style={styles.backupButtonText}>Copy recipes only</Text>
              </Pressable>
            </View>

            <View style={styles.searchWrap}>
              <Text style={styles.searchIcon}>⌕</Text>
              <TextInput
                value={search}
                onChangeText={setSearch}
                placeholder="Search your pantry"
                placeholderTextColor="#9A9A91"
                style={styles.searchInput}
              />
              {search.length > 0 && (
                <Pressable onPress={() => setSearch('')} hitSlop={10}>
                  <Text style={styles.clearSearch}>×</Text>
                </Pressable>
              )}
            </View>

            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.categories}>
              {(['All', 'Pantry', 'Fridge', 'Freezer'] as const).map((itemCategory) => (
                <Pressable
                  key={itemCategory}
                  style={[styles.categoryChip, activeCategory === itemCategory && styles.categoryChipActive]}
                  onPress={() => setActiveCategory(itemCategory)}
                >
                  <Text style={[styles.categoryText, activeCategory === itemCategory && styles.categoryTextActive]}>
                    {itemCategory === 'All' ? 'All items' : `${categoryIcons[itemCategory]}  ${itemCategory}`}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>

            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>{activeCategory === 'All' ? 'All items' : activeCategory}</Text>
              <Text style={styles.itemCount}>{filteredItems.length} items</Text>
            </View>

            {filteredItems.map((item) => {
              const days = daysUntil(item.expiry);
              const urgent = Boolean(item.expiry) && days <= 7;
              const displayedQuantity = displayInventoryQuantity(item);
              return (
                <View key={item.id} style={styles.itemCard}>
                  <View style={[styles.itemEmoji, urgent && styles.itemEmojiUrgent]}>
                    <Text style={styles.emojiText}>{item.emoji}</Text>
                  </View>
                  <Pressable style={styles.itemInfo} onPress={() => openEditItem(item)}>
                    <View style={styles.itemNameRow}>
                      <Text style={styles.itemName}>{item.name}</Text>
                      <Text style={styles.editLabel}>Edit</Text>
                    </View>
                    <View style={styles.itemMeta}>
                      <View style={[styles.metaDot, urgent ? styles.metaDotWarm : styles.metaDotGreen]} />
                      <Text style={[styles.expiryText, urgent && styles.expiryTextWarm]}>
                        {item.size ? `${item.size} · ` : ''}{expiryLabel(item.expiry)}
                      </Text>
                    </View>
                  </Pressable>
                  <View style={styles.quantityControl}>
                    <Pressable style={styles.quantityButton} onPress={() => changeQuantity(item.id, -1)}>
                      <Text style={styles.quantityButtonText}>−</Text>
                    </Pressable>
                    <View style={styles.quantityValue}>
                      <Text style={styles.quantityNumber}>{displayedQuantity.quantity}</Text>
                      <Text style={styles.quantityUnit}>{displayedQuantity.unit}</Text>
                    </View>
                    <Pressable style={styles.quantityButton} onPress={() => changeQuantity(item.id, 1)}>
                      <Text style={styles.quantityButtonText}>+</Text>
                    </Pressable>
                  </View>
                </View>
              );
            })}

            {filteredItems.length === 0 && (
              <View style={styles.emptyState}>
                <Text style={styles.emptyEmoji}>🧺</Text>
                <Text style={styles.emptyTitle}>Nothing here yet</Text>
                <Text style={styles.emptyText}>Add an item or try a different search.</Text>
              </View>
            )}
          </ScrollView>
        ) : activeTab === 'Recipes' ? (
          <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>Your recipes</Text>
              <Text style={styles.itemCount}>{recipes.length} recipes</Text>
            </View>
            <Text style={styles.recipeIntro}>See what you can make with the ingredients in your pantry.</Text>
            {recipeMessage ? (
              <View style={styles.restoreBanner}>
                <Text style={styles.restoreBannerText}>{recipeMessage}</Text>
              </View>
            ) : null}
            {recipes.map((recipe) => (
              <View key={recipe.id} style={styles.recipeCard}>
                <View style={styles.recipeHeader}>
                  <View style={styles.recipeHeading}>
                    <Text style={styles.recipeName}>{recipe.name}</Text>
                    <Text style={styles.recipeServings}>Makes {recipe.servings} servings</Text>
                  </View>
                  <Pressable style={styles.recipeEditButton} onPress={() => openEditRecipe(recipe)}>
                    <Text style={styles.recipeEditText}>Edit</Text>
                  </Pressable>
                </View>
                <Text style={styles.ingredientHeading}>INGREDIENTS ON HAND</Text>
                {recipe.ingredients.map((ingredient) => {
                  const status = ingredientStatus(ingredient);
                  const available = status.startsWith('Have ');
                  return (
                    <View key={ingredient.id} style={styles.recipeIngredient}>
                      <View style={styles.recipeIngredientCopy}>
                        <Text style={styles.recipeIngredientName}>
                          {ingredient.amount} {ingredient.unit} {ingredient.name}
                        </Text>
                        <Text style={[styles.recipeIngredientStatus, available ? styles.statusAvailable : styles.statusMissing]}>
                          {status}
                        </Text>
                      </View>
                      <Text style={[styles.statusMark, available ? styles.statusAvailable : styles.statusMissing]}>
                        {available ? '✓' : '·'}
                      </Text>
                    </View>
                  );
                })}
                {recipe.instructions ? (
                  <Text style={styles.recipeInstructions} numberOfLines={3}>{recipe.instructions}</Text>
                ) : null}
                {recipe.sourceUrl ? <Text style={styles.recipeSource}>Imported from a recipe webpage</Text> : null}
                <Pressable
                  style={[styles.countToggle, recipeIsCounting(recipe) && styles.countToggleOn]}
                  onPress={() => toggleRecipeCounting(recipe)}
                  accessibilityLabel={`Count ${recipe.name} toward shopping totals`}
                >
                  <Text style={[styles.countToggleText, recipeIsCounting(recipe) && styles.countToggleTextOn]}>
                    Count toward totals: {recipeIsCounting(recipe) ? 'On' : 'Off'}
                  </Text>
                </Pressable>
                <Pressable style={styles.missingButton} onPress={() => addMissingToShoppingList(recipe)}>
                  <Text style={styles.missingButtonText}>Add missing to shopping list</Text>
                </Pressable>
                <Pressable style={styles.cookButton} onPress={() => cookRecipe(recipe)}>
                  <Text style={styles.cookButtonText}>Bake / cook</Text>
                </Pressable>
              </View>
            ))}
            {recipes.length === 0 && (
              <View style={styles.emptyState}>
                <Text style={styles.emptyEmoji}>📖</Text>
                <Text style={styles.emptyTitle}>No recipes yet</Text>
                <Text style={styles.emptyText}>Add a recipe to compare its ingredients with your pantry.</Text>
              </View>
            )}
          </ScrollView>
        ) : (
          <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>Shopping list</Text>
              <Text style={styles.itemCount}>{shoppingEntries.filter((entry) => !entry.checked).length} to get</Text>
            </View>
            <Text style={styles.recipeIntro}>Missing recipe ingredients, combined across recipes. Baked/cooked recipes drop off these totals.</Text>
            {shoppingEntries.map((entry) => (
              <View key={entry.id} style={[styles.shoppingCard, entry.checked && styles.shoppingCardChecked]}>
                <Pressable
                  style={[styles.shoppingCheck, entry.checked && styles.shoppingCheckActive]}
                  onPress={() => toggleShoppingEntry(entry.id)}
                  accessibilityLabel={entry.checked ? `Mark ${entry.ingredientName} as needed` : `Mark ${entry.ingredientName} as purchased`}
                >
                  <Text style={styles.shoppingCheckText}>{entry.checked ? '✓' : ''}</Text>
                </Pressable>
                <View style={styles.shoppingItemCopy}>
                  <Text style={[styles.shoppingItemName, entry.checked && styles.shoppingItemNameChecked]}>
                    {formatAmount(roundShoppingQuantity(entry.quantity))} {entry.unit} {entry.ingredientName}
                  </Text>
                  <Text style={styles.shoppingItemSource}>
                    {entry.kind === 'missing' ? 'Needed for' : 'Restock after'}{' '}
                    {(entry.sources ?? [entry.recipeName]).join(', ')}
                  </Text>
                </View>
                <Pressable onPress={() => removeShoppingEntry(entry.id)} accessibilityLabel={`Remove ${entry.ingredientName} from shopping list`}>
                  <Text style={styles.shoppingRemove}>×</Text>
                </Pressable>
              </View>
            ))}
            {shoppingEntries.length === 0 && (
              <View style={styles.emptyState}>
                <Text style={styles.emptyEmoji}>🛒</Text>
                <Text style={styles.emptyTitle}>Your list is clear</Text>
                <Text style={styles.emptyText}>Check a recipe to add what’s missing.</Text>
              </View>
            )}
          </ScrollView>
        )}

        {activeTab !== 'Shopping' && (
          <Pressable
            style={styles.fab}
            onPress={activeTab === 'Recipes' ? openAddRecipe : openAddItem}
            accessibilityLabel={activeTab === 'Recipes' ? 'Add recipe' : 'Add pantry item'}
          >
            <Text style={styles.fabText}>+</Text>
          </Pressable>
        )}

        <View style={styles.tabBar}>
          <Pressable style={styles.tab} onPress={() => setActiveTab('Inventory')}>
            <Text style={[styles.tabIcon, activeTab === 'Inventory' && styles.tabIconActive]}>▦</Text>
            <Text style={[styles.tabText, activeTab === 'Inventory' && styles.tabTextActive]}>Inventory</Text>
          </Pressable>
          <Pressable style={styles.tab} onPress={() => setActiveTab('Recipes')}>
            <Text style={[styles.tabIcon, activeTab === 'Recipes' && styles.tabIconActive]}>♨</Text>
            <Text style={[styles.tabText, activeTab === 'Recipes' && styles.tabTextActive]}>Recipes</Text>
          </Pressable>
          <Pressable style={styles.tab} onPress={() => setActiveTab('Shopping')}>
            <Text style={[styles.tabIcon, activeTab === 'Shopping' && styles.tabIconActive]}>◫</Text>
            <Text style={[styles.tabText, activeTab === 'Shopping' && styles.tabTextActive]}>Shopping</Text>
          </Pressable>
        </View>

        <Modal visible={pasteBackupVisible} animationType="slide" transparent onRequestClose={() => setPasteBackupVisible(false)}>
          <Pressable style={styles.modalBackdrop} onPress={() => setPasteBackupVisible(false)}>
            <Pressable style={styles.modalSheet} onPress={() => undefined}>
              <View style={styles.modalHandle} />
              <Text style={styles.modalTitle}>Paste backup</Text>
              <Text style={styles.importHint}>Paste the full backup text, then choose: Restore replaces your current items, recipes, and shopping list. Merge recipes only adds recipes you do not already have and keeps your pantry and shopping list untouched.</Text>
              <TextInput
                value={pasteBackupText}
                onChangeText={setPasteBackupText}
                placeholder="Paste backup text here"
                placeholderTextColor="#A2A298"
                style={[styles.field, styles.importTextField]}
                multiline
                textAlignVertical="top"
                autoCapitalize="none"
                autoCorrect={false}
              />
              <Pressable style={styles.addButton} onPress={restorePastedBackup}>
                <Text style={styles.addButtonText}>Restore pasted backup (replace everything)</Text>
              </Pressable>
              <Pressable style={styles.countToggle} onPress={mergePastedRecipes}>
                <Text style={styles.countToggleText}>Merge recipes only (keep my pantry)</Text>
              </Pressable>
            </Pressable>
          </Pressable>
        </Modal>

        <Modal visible={modalVisible} animationType="slide" transparent onRequestClose={() => setModalVisible(false)}>
          <Pressable style={styles.modalBackdrop} onPress={() => setModalVisible(false)}>
            <Pressable style={styles.modalSheet} onPress={() => undefined}>
              <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
                <View style={styles.modalHandle} />
                <Text style={styles.modalTitle}>{editingItemId ? 'Edit pantry item' : 'Add pantry item'}</Text>

                <Pressable style={styles.scanButton} onPress={openScanner} disabled={lookupLoading}>
                  <Text style={styles.scanButtonIcon}>▦</Text>
                  <Text style={styles.scanButtonText}>
                    {lookupLoading ? 'Looking up product…' : barcode ? 'Scan another barcode' : 'Scan UPC / barcode (optional)'}
                  </Text>
                </Pressable>

                {barcode ? <Text style={styles.barcodeLabel}>Barcode: {barcode}</Text> : null}
                {!barcode ? <Text style={styles.importHint}>No barcode? Skip scanning and enter the item details below.</Text> : null}

                <Text style={styles.fieldLabel}>Item name</Text>
                <TextInput value={name} onChangeText={changeItemName} placeholder="e.g. Almond milk" placeholderTextColor="#A2A298" style={styles.field} />

                <Text style={styles.fieldLabel}>
                  {getUnitMeasure(unit)?.dimension === 'count' || !getUnitMeasure(unit)
                    ? `Amount left in ${unit || 'units'} (including partial)`
                    : `Amount left (${unit})`}
                </Text>
                <TextInput
                  value={quantity}
                  onChangeText={setQuantity}
                  keyboardType="decimal-pad"
                  placeholder="e.g. 0.5"
                  placeholderTextColor="#A2A298"
                  style={styles.field}
                />
                {(getUnitMeasure(unit)?.dimension === 'count' || !getUnitMeasure(unit)) && (
                  <View style={styles.quickAmounts}>
                    <Text style={styles.quickAmountsLabel}>Tap amount left</Text>
                    {[
                      { label: '¼', value: '0.25' },
                      { label: '½', value: '0.5' },
                      { label: '¾', value: '0.75' },
                      { label: '1', value: '1' },
                      { label: '1½', value: '1.5' },
                      { label: '1¾', value: '1.75' },
                    ].map((amount) => (
                      <Pressable key={amount.label} style={styles.quickAmount} onPress={() => setQuantity(amount.value)}>
                        <Text style={styles.quickAmountText}>{amount.label}</Text>
                      </Pressable>
                    ))}
                  </View>
                )}

                <Text style={styles.fieldLabel}>Unit</Text>
                <UnitSelector value={unit} onChange={(value) => { setUnit(value); setUnitTouched(true); }} suggested={suggestedUnitsFor(name)} />
                {getUnitMeasure(unit)?.dimension === 'count' || !getUnitMeasure(unit) ? (
                  <>
                    <Text style={styles.importHint}>
                      Enter the total you have, including partial packages. For one 5 lb bag that is ¾ full, tap ¾; for one full plus ¾ of another, enter 1¾.
                    </Text>
                    <Text style={styles.fieldLabel}>Contents in one {singularUnitLabel(unit)} (optional)</Text>
                    <TextInput
                      value={size}
                      onChangeText={setSize}
                      placeholder={unit === 'sticks' ? 'e.g. 8 tbsp' : unit === 'cartons' ? 'e.g. 18 eggs' : 'e.g. 8 oz, 5 lb, or 32 tbsp'}
                      placeholderTextColor="#A2A298"
                      style={styles.field}
                    />
                    {contentsRemaining ? (
                      <Text style={styles.packagePreview}>
                        That is {contentsRemaining.estimated ? '~' : ''}{formatAmount(contentsRemaining.amount)} {contentsRemaining.unit} on hand{contentsRemaining.estimated ? ' (typical package size — enter the real size to be exact)' : ''}.
                      </Text>
                    ) : null}
                    <Text style={styles.importHint}>
                      Example: 4 sticks × 8 tbsp each, or 1 box × 32 tbsp total. Both are comparable with recipe amounts in tablespoons.
                    </Text>
                  </>
                ) : null}

                <Text style={styles.fieldLabel}>Storage</Text>
                <View style={styles.modalCategories}>
                  {(['Pantry', 'Fridge', 'Freezer'] as Category[]).map((entry) => (
                    <Pressable
                      key={entry}
                      style={[styles.modalCategory, category === entry && styles.modalCategoryActive]}
                      onPress={() => setCategory(entry)}
                    >
                      <Text>{categoryIcons[entry]}</Text>
                      <Text style={[styles.modalCategoryText, category === entry && styles.modalCategoryTextActive]}>{entry}</Text>
                    </Pressable>
                  ))}
                </View>

                <Text style={styles.fieldLabel}>Best-by / expiry date (optional)</Text>
                <TextInput value={expiry} onChangeText={setExpiry} placeholder="YYYY-MM-DD" placeholderTextColor="#A2A298" style={styles.field} />
                <Text style={styles.importHint}>
                  Leave blank for items without a date. If the same item has different dates, add each date as a separate entry. Recipes combine matching entries and use the soonest-expiring stock first.
                </Text>

                <Pressable style={styles.addButton} onPress={addItem}>
                  <Text style={styles.addButtonText}>{editingItemId ? 'Save changes' : 'Add item'}</Text>
                </Pressable>
                {editingItemId ? (
                  <Pressable
                    style={styles.removeItemButton}
                    onPress={() => {
                      const item = items.find((entry) => entry.id === editingItemId);
                      if (item) removeItem(item);
                    }}
                  >
                    <Text style={styles.removeItemText}>{confirmRemoveItemId === editingItemId ? 'Tap again to confirm remove' : 'Remove item'}</Text>
                  </Pressable>
                ) : null}
              </ScrollView>
            </Pressable>
          </Pressable>
        </Modal>

        <Modal visible={recipeModalVisible} animationType="slide" transparent onRequestClose={() => setRecipeModalVisible(false)}>
          <Pressable style={styles.modalBackdrop} onPress={() => setRecipeModalVisible(false)}>
            <Pressable style={styles.recipeModalSheet} onPress={() => undefined}>
              <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
                <View style={styles.modalHandle} />
                <Text style={styles.modalTitle}>{editingRecipeId ? 'Edit recipe' : 'Add a recipe'}</Text>

                <Text style={styles.fieldLabel}>Paste recipe text</Text>
                <TextInput
                  value={recipeImportText}
                  onChangeText={setRecipeImportText}
                  placeholder={'Recipe name\nIngredients:\n2 cups flour\n1 egg\n\nInstructions:\n...'}
                  placeholderTextColor="#A2A298"
                  style={[styles.field, styles.importTextField]}
                  multiline
                  textAlignVertical="top"
                />
                <Pressable style={styles.importButton} onPress={importRecipeText}>
                  <Text style={styles.importButtonText}>Read pasted recipe</Text>
                </Pressable>

                <Text style={styles.fieldLabel}>Or import a recipe webpage</Text>
                <View style={styles.fieldRow}>
                  <View style={styles.ingredientNameField}>
                    <TextInput
                      value={recipeImportUrl}
                      onChangeText={setRecipeImportUrl}
                      placeholder="https://..."
                      placeholderTextColor="#A2A298"
                      keyboardType="url"
                      autoCapitalize="none"
                      autoCorrect={false}
                      style={styles.field}
                    />
                  </View>
                  <Pressable style={[styles.addIngredientButton, recipeImportLoading && styles.disabledButton]} onPress={importRecipeUrl} disabled={recipeImportLoading}>
                    <Text style={styles.addIngredientText}>{recipeImportLoading ? '...' : 'Import'}</Text>
                  </Pressable>
                </View>
                <Text style={styles.importHint}>Webpage import depends on the site allowing access. If it fails, copy and paste the recipe text above.</Text>

                <Text style={styles.fieldLabel}>Recipe name</Text>
                <TextInput value={recipeName} onChangeText={setRecipeName} placeholder="e.g. Berry breakfast bowl" placeholderTextColor="#A2A298" style={styles.field} />

                <Text style={styles.fieldLabel}>Servings</Text>
                <TextInput value={recipeServings} onChangeText={setRecipeServings} keyboardType="decimal-pad" style={styles.field} />

                <Text style={styles.fieldLabel}>Ingredients</Text>
                {draftIngredients.length > 0 ? (
                  <Text style={styles.importHint}>Tap an ingredient to edit its name, amount, or unit.</Text>
                ) : null}
                {draftIngredients.map((ingredient) => (
                  <View
                    key={ingredient.id}
                    style={[
                      styles.draftIngredient,
                      editingDraftIngredientId === ingredient.id && styles.draftIngredientEditing,
                    ]}
                  >
                    <Pressable
                      style={styles.draftIngredientMain}
                      onPress={() => startEditingDraftIngredient(ingredient)}
                      accessibilityRole="button"
                      accessibilityLabel={`Edit ${ingredient.amount} ${ingredient.unit} ${ingredient.name}`}
                    >
                      <Text style={styles.draftIngredientText}>
                        {ingredient.amount} {ingredient.unit} {ingredient.name}
                      </Text>
                      <Text style={styles.editIngredientText}>
                        {editingDraftIngredientId === ingredient.id ? 'Editing' : 'Edit'}
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => removeDraftIngredient(ingredient.id)}
                      accessibilityRole="button"
                      accessibilityLabel={`Remove ${ingredient.name}`}
                    >
                      <Text style={styles.removeIngredientText}>×</Text>
                    </Pressable>
                  </View>
                ))}
                <View style={styles.fieldRow}>
                  <View style={styles.ingredientNameField}>
                    <TextInput
                      value={draftIngredientName}
                      onChangeText={changeDraftIngredientName}
                      placeholder="Ingredient needed"
                      placeholderTextColor="#A2A298"
                      style={styles.field}
                    />
                  </View>
                </View>
                <View style={[styles.fieldRow, styles.ingredientInputRow]}>
                  <View style={styles.ingredientAmountField}>
                    <TextInput
                      value={draftIngredientAmount}
                      onChangeText={setDraftIngredientAmount}
                      keyboardType="decimal-pad"
                      placeholder="Amount needed"
                      placeholderTextColor="#A2A298"
                      style={styles.field}
                    />
                  </View>
                  <Pressable style={styles.addIngredientButton} onPress={addDraftIngredient}>
                    <Text style={styles.addIngredientText}>{editingDraftIngredientId ? 'Update' : 'Add'}</Text>
                  </Pressable>
                  {editingDraftIngredientId ? (
                    <Pressable style={styles.cancelIngredientButton} onPress={clearDraftIngredientForm}>
                      <Text style={styles.cancelIngredientText}>Cancel</Text>
                    </Pressable>
                  ) : null}
                </View>
                <Text style={styles.fieldLabel}>Unit needed</Text>
                <UnitSelector
                  value={draftIngredientUnit}
                  onChange={changeDraftIngredientUnit}
                  suggested={suggestedRecipeUnitsFor(draftIngredientName)}
                />

                <Text style={styles.fieldLabel}>Instructions (optional)</Text>
                <TextInput
                  value={recipeInstructions}
                  onChangeText={setRecipeInstructions}
                  placeholder="How to make it"
                  placeholderTextColor="#A2A298"
                  style={[styles.field, styles.instructionsField]}
                  multiline
                  textAlignVertical="top"
                />
                <Pressable style={styles.addButton} onPress={saveRecipe}>
                  <Text style={styles.addButtonText}>{editingRecipeId ? 'Save recipe' : 'Add recipe'}</Text>
                </Pressable>
              </ScrollView>
            </Pressable>
          </Pressable>
        </Modal>

        <Modal visible={scannerVisible} animationType="slide" onRequestClose={() => setScannerVisible(false)}>
          <View style={styles.scanner}>
            <CameraView
              style={StyleSheet.absoluteFill}
              facing="back"
              barcodeScannerSettings={{ barcodeTypes: ['upc_a', 'upc_e', 'ean13', 'ean8'] }}
              onBarcodeScanned={handleBarcodeScanned}
            />
            <View style={styles.scannerHeader}>
              <Pressable style={styles.scannerClose} onPress={() => setScannerVisible(false)}>
                <Text style={styles.scannerCloseText}>×</Text>
              </Pressable>
              <Text style={styles.scannerTitle}>Scan a barcode</Text>
              <Text style={styles.scannerHint}>Line up the barcode inside the frame</Text>
            </View>
            <View pointerEvents="none" style={styles.scannerFrameWrap}>
              <View style={styles.scannerFrame} />
            </View>
            <View style={styles.scannerFooter}>
              <Text style={styles.scannerFooterText}>UPC-A · UPC-E · EAN-13 · EAN-8</Text>
            </View>
          </View>
        </Modal>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#F7F7F2' },
  header: { height: 96, paddingHorizontal: 22, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  kicker: { color: '#9A9A91', fontSize: 11, fontWeight: '800', letterSpacing: 1.8, marginBottom: 4 },
  title: { color: '#1E1F1A', fontSize: 28, fontWeight: '800', letterSpacing: -0.7 },
  content: { paddingHorizontal: 20, paddingBottom: 150 },
  summaryRow: { flexDirection: 'row', gap: 12, marginBottom: 18 },
  summaryCard: { flex: 1, height: 112, borderRadius: 20, backgroundColor: '#E3EDD8', padding: 14 },
  summaryCardWarm: { backgroundColor: '#F1DFC7' },
  summaryIcon: { position: 'absolute', right: 14, top: 12, color: '#738263', fontSize: 18 },
  summaryValue: { color: '#1E1F1A', fontSize: 31, fontWeight: '800', marginTop: 28 },
  summaryLabel: { color: '#65685C', fontSize: 13, fontWeight: '700', marginTop: 2 },
  sampleBanner: { backgroundColor: '#FFF3E0', borderRadius: 16, padding: 14, marginBottom: 12 },
  sampleBannerTitle: { color: '#7A4A12', fontSize: 14, fontWeight: '800', marginBottom: 4 },
  sampleBannerText: { color: '#7A4A12', fontSize: 12, lineHeight: 17 },
  sampleBannerButton: { alignSelf: 'flex-start', marginTop: 10, backgroundColor: '#FFFFFF', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8 },
  sampleBannerButtonText: { color: '#7A4A12', fontSize: 12, fontWeight: '800' },
  restoreBanner: { backgroundColor: '#E8EFDF', borderRadius: 16, padding: 14, marginBottom: 12 },
  restoreBannerText: { color: '#263B2B', fontSize: 13, fontWeight: '700', lineHeight: 18 },
  versionText: { color: '#9A9A91', fontSize: 11, marginBottom: 8 },
  backupRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 12 },
  backupButton: { flexGrow: 1, flexBasis: '47%', height: 40, borderRadius: 12, backgroundColor: '#E8EFDF', alignItems: 'center', justifyContent: 'center' },
  backupButtonText: { color: '#263B2B', fontSize: 12, fontWeight: '800' },
  searchWrap: { height: 54, borderRadius: 16, backgroundColor: '#FFFFFF', flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, borderWidth: 1, borderColor: '#EBEBE5' },
  searchIcon: { color: '#77786F', fontSize: 23, marginRight: 8, marginTop: -3 },
  searchInput: { flex: 1, color: '#1E1F1A', fontSize: 15 },
  clearSearch: { color: '#77786F', fontSize: 24 },
  categories: { gap: 8, paddingVertical: 16 },
  categoryChip: { height: 38, borderRadius: 19, backgroundColor: '#FFFFFF', paddingHorizontal: 14, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#E6E6DF' },
  categoryChipActive: { backgroundColor: '#263B2B', borderColor: '#263B2B' },
  categoryText: { color: '#66685F', fontSize: 13, fontWeight: '700' },
  categoryTextActive: { color: '#FFFFFF' },
  sectionHeader: { height: 42, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  sectionTitle: { color: '#24251F', fontSize: 19, fontWeight: '800' },
  itemCount: { color: '#9A9A91', fontSize: 12, fontWeight: '700' },
  itemCard: { minHeight: 86, borderRadius: 18, backgroundColor: '#FFFFFF', marginBottom: 10, paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderColor: '#EFEFE8' },
  itemEmoji: { width: 58, height: 58, borderRadius: 16, backgroundColor: '#EFF3E9', alignItems: 'center', justifyContent: 'center' },
  itemEmojiUrgent: { backgroundColor: '#F8EADF' },
  emojiText: { fontSize: 28 },
  itemInfo: { flex: 1, marginLeft: 12, marginRight: 6 },
  itemNameRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 7 },
  itemName: { color: '#24251F', fontSize: 15, fontWeight: '800', flex: 1 },
  editLabel: { color: '#6E8061', fontSize: 11, fontWeight: '800', marginLeft: 5 },
  itemMeta: { flexDirection: 'row', alignItems: 'center' },
  metaDot: { width: 6, height: 6, borderRadius: 3, marginRight: 6 },
  metaDotGreen: { backgroundColor: '#7F9A69' },
  metaDotWarm: { backgroundColor: '#D79A58' },
  expiryText: { color: '#85877D', fontSize: 11, fontWeight: '600' },
  expiryTextWarm: { color: '#B66F3B' },
  quantityControl: { flexDirection: 'row', alignItems: 'center', marginRight: 2 },
  quantityButton: { width: 30, height: 34, borderRadius: 10, backgroundColor: '#F4F4EF', alignItems: 'center', justifyContent: 'center' },
  quantityButtonText: { color: '#55574F', fontSize: 17, fontWeight: '700' },
  quantityValue: { width: 42, alignItems: 'center' },
  quantityNumber: { color: '#24251F', fontSize: 14, fontWeight: '800', lineHeight: 16 },
  quantityUnit: { color: '#A0A196', fontSize: 9, fontWeight: '700' },
  emptyState: { alignItems: 'center', paddingVertical: 50 },
  emptyEmoji: { fontSize: 42, marginBottom: 12 },
  emptyTitle: { color: '#24251F', fontSize: 18, fontWeight: '800' },
  emptyText: { color: '#8D8E84', fontSize: 13, marginTop: 6, textAlign: 'center' },
  recipeIntro: { color: '#85877D', fontSize: 13, lineHeight: 19, marginBottom: 14 },
  recipeCard: { borderRadius: 18, backgroundColor: '#FFFFFF', marginBottom: 12, padding: 16, borderWidth: 1, borderColor: '#EFEFE8' },
  recipeHeader: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 14 },
  recipeHeading: { flex: 1, marginRight: 8 },
  recipeName: { color: '#24251F', fontSize: 18, fontWeight: '800' },
  recipeServings: { color: '#85877D', fontSize: 12, marginTop: 4 },
  recipeEditButton: { backgroundColor: '#F3F4EF', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 7 },
  recipeEditText: { color: '#52654A', fontSize: 12, fontWeight: '800' },
  ingredientHeading: { color: '#98998F', fontSize: 10, letterSpacing: 1, fontWeight: '800', marginBottom: 5 },
  recipeIngredient: { minHeight: 44, flexDirection: 'row', alignItems: 'center', borderBottomWidth: 1, borderBottomColor: '#F1F1EC', paddingVertical: 7 },
  recipeIngredientCopy: { flex: 1 },
  recipeIngredientName: { color: '#33352E', fontSize: 13, fontWeight: '700' },
  recipeIngredientStatus: { fontSize: 11, marginTop: 3 },
  statusMark: { fontSize: 18, fontWeight: '800', marginLeft: 8 },
  statusAvailable: { color: '#66814F' },
  statusMissing: { color: '#B66F3B' },
  recipeInstructions: { color: '#77796F', fontSize: 12, lineHeight: 18, marginTop: 12 },
  recipeSource: { color: '#8D8E84', fontSize: 11, marginTop: 8 },
  missingButton: { height: 42, borderRadius: 13, backgroundColor: '#E8EFDF', alignItems: 'center', justifyContent: 'center', marginTop: 12 },
  countToggle: { borderWidth: 1, borderColor: '#D7D8D0', backgroundColor: '#FFFFFF', borderRadius: 14, paddingVertical: 11, alignItems: 'center', marginTop: 12 },
  countToggleOn: { backgroundColor: '#E8EFDF', borderColor: '#AAB99A' },
  countToggleText: { color: '#77796F', fontSize: 13, fontWeight: '700' },
  countToggleTextOn: { color: '#263B2B' },
  missingButtonText: { color: '#263B2B', fontSize: 13, fontWeight: '800' },
  cookButton: { height: 46, borderRadius: 13, backgroundColor: '#263B2B', alignItems: 'center', justifyContent: 'center', marginTop: 14 },
  cookButtonText: { color: '#FFFFFF', fontSize: 14, fontWeight: '800' },
  shoppingCard: { minHeight: 78, borderRadius: 16, backgroundColor: '#FFFFFF', marginBottom: 9, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderColor: '#EFEFE8' },
  shoppingCardChecked: { opacity: 0.62 },
  shoppingCheck: { width: 25, height: 25, borderRadius: 8, borderWidth: 1.5, borderColor: '#C6C9BE', alignItems: 'center', justifyContent: 'center' },
  shoppingCheckActive: { backgroundColor: '#6D855A', borderColor: '#6D855A' },
  shoppingCheckText: { color: '#FFFFFF', fontSize: 15, fontWeight: '800' },
  shoppingItemCopy: { flex: 1, marginLeft: 12 },
  shoppingItemName: { color: '#2D2F28', fontSize: 14, fontWeight: '800' },
  shoppingItemNameChecked: { textDecorationLine: 'line-through', color: '#85877D' },
  shoppingItemSource: { color: '#92948A', fontSize: 11, marginTop: 4 },
  shoppingRemove: { color: '#9A9A91', fontSize: 24, paddingHorizontal: 5 },
  shoppingEmpty: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingBottom: 120 },
  fab: { position: 'absolute', right: 24, bottom: 90, width: 58, height: 58, borderRadius: 29, backgroundColor: '#263B2B', alignItems: 'center', justifyContent: 'center', shadowColor: '#000', shadowOpacity: 0.18, shadowRadius: 10, shadowOffset: { width: 0, height: 5 }, elevation: 8 },
  fabText: { color: '#FFFFFF', fontSize: 32, lineHeight: 34, marginTop: -2 },
  tabBar: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 78, backgroundColor: '#FFFFFF', borderTopWidth: 1, borderTopColor: '#EFEFE8', flexDirection: 'row', paddingBottom: 8 },
  tab: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  tabIcon: { color: '#A3A49B', fontSize: 19, marginBottom: 3 },
  tabIconActive: { color: '#263B2B' },
  tabText: { color: '#A3A49B', fontSize: 11, fontWeight: '700' },
  tabTextActive: { color: '#263B2B' },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(24,28,22,0.38)', justifyContent: 'flex-end' },
  modalSheet: { maxHeight: '90%', backgroundColor: '#FBFBF7', borderTopLeftRadius: 28, borderTopRightRadius: 28, paddingHorizontal: 22, paddingTop: 10, paddingBottom: 28 },
  recipeModalSheet: { maxHeight: '90%', backgroundColor: '#FBFBF7', borderTopLeftRadius: 28, borderTopRightRadius: 28, paddingHorizontal: 22, paddingTop: 10, paddingBottom: 24 },
  modalHandle: { width: 42, height: 5, borderRadius: 3, backgroundColor: '#D7D8D0', alignSelf: 'center', marginBottom: 12 },
  modalTitle: { color: '#24251F', fontSize: 23, fontWeight: '800', marginBottom: 18 },
  fieldLabel: { color: '#73766B', fontSize: 12, fontWeight: '800', marginBottom: 7, marginTop: 10 },
  field: { height: 50, borderRadius: 14, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E7E8E1', paddingHorizontal: 14, color: '#24251F', fontSize: 15 },
  quickAmounts: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 7, marginTop: 8 },
  quickAmountsLabel: { color: '#85877D', fontSize: 11, fontWeight: '700', marginRight: 2 },
  quickAmount: { minWidth: 38, height: 32, borderRadius: 16, backgroundColor: '#E8EFDF', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 10 },
  quickAmountText: { color: '#405638', fontSize: 12, fontWeight: '800' },
  packagePreview: { color: '#405638', fontSize: 12, fontWeight: '800', marginTop: 7 },
  fieldRow: { flexDirection: 'row', gap: 12 },
  fieldHalf: { flex: 1 },
  unitPicker: { marginTop: 2 },
  unitPickerLabel: { color: '#85877D', fontSize: 10, fontWeight: '700', marginBottom: 6 },
  unitChoices: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  allUnits: { gap: 7, paddingVertical: 8 },
  unitChip: { minHeight: 32, borderRadius: 16, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E5E7DF', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 11 },
  unitChipActive: { backgroundColor: '#263B2B', borderColor: '#263B2B' },
  unitChipText: { color: '#66685F', fontSize: 12, fontWeight: '700' },
  unitChipTextActive: { color: '#FFFFFF' },
  modalCategories: { flexDirection: 'row', gap: 8 },
  modalCategory: { flex: 1, height: 48, borderRadius: 14, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#E7E8E1', alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 5 },
  modalCategoryActive: { backgroundColor: '#E8EFDF', borderColor: '#AAB99A' },
  modalCategoryText: { color: '#77796F', fontSize: 12, fontWeight: '700' },
  modalCategoryTextActive: { color: '#263B2B' },
  removeItemButton: { alignItems: 'center', paddingVertical: 14 },
  removeItemText: { color: '#B64B3F', fontSize: 14, fontWeight: '700' },
  draftIngredient: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderBottomWidth: 1, borderBottomColor: '#EDEEE7', borderRadius: 10, paddingHorizontal: 6 },
  draftIngredientEditing: { backgroundColor: '#E8EFDF' },
  draftIngredientMain: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 10, paddingRight: 8 },
  draftIngredientText: { flex: 1, color: '#42443C', fontSize: 13, fontWeight: '600' },
  editIngredientText: { color: '#4F6B45', fontSize: 12, fontWeight: '800', paddingLeft: 8 },
  cancelIngredientButton: { height: 50, minWidth: 64, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  cancelIngredientText: { color: '#8D8E84', fontSize: 13, fontWeight: '700' },
  removeIngredientText: { color: '#B64B3F', fontSize: 24, paddingHorizontal: 8 },
  ingredientInputRow: { alignItems: 'center', marginTop: 8 },
  ingredientNameField: { flex: 1 },
  ingredientAmountField: { flex: 0.8 },
  addIngredientButton: { height: 50, minWidth: 58, borderRadius: 13, backgroundColor: '#E8EFDF', alignItems: 'center', justifyContent: 'center' },
  addIngredientText: { color: '#263B2B', fontSize: 13, fontWeight: '800' },
  instructionsField: { height: 90, paddingTop: 13 },
  importTextField: { height: 130, paddingTop: 12 },
  importButton: { height: 42, borderRadius: 13, backgroundColor: '#E8EFDF', alignItems: 'center', justifyContent: 'center', marginTop: 8 },
  importButtonText: { color: '#263B2B', fontSize: 13, fontWeight: '800' },
  importHint: { color: '#8D8E84', fontSize: 11, lineHeight: 16, marginTop: 7 },
  disabledButton: { opacity: 0.6 },
  scanButton: { height: 48, borderRadius: 14, backgroundColor: '#E8EFDF', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, marginBottom: 4 },
  scanButtonIcon: { color: '#263B2B', fontSize: 18 },
  scanButtonText: { color: '#263B2B', fontSize: 14, fontWeight: '800' },
  barcodeLabel: { color: '#77796F', fontSize: 11, fontWeight: '600', marginTop: 7 },
  scanner: { flex: 1, backgroundColor: '#111' },
  scannerHeader: { position: 'absolute', top: 54, left: 20, right: 20, alignItems: 'center' },
  scannerClose: { alignSelf: 'flex-start', width: 42, height: 42, borderRadius: 21, backgroundColor: 'rgba(0,0,0,0.55)', alignItems: 'center', justifyContent: 'center' },
  scannerCloseText: { color: '#FFFFFF', fontSize: 30, lineHeight: 34 },
  scannerTitle: { color: '#FFFFFF', fontSize: 23, fontWeight: '800', marginTop: 10 },
  scannerHint: { color: '#FFFFFF', fontSize: 14, marginTop: 6 },
  scannerFrameWrap: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  scannerFrame: { width: '82%', height: 170, borderColor: '#FFFFFF', borderWidth: 2, borderRadius: 18, backgroundColor: 'transparent' },
  scannerFooter: { position: 'absolute', bottom: 60, left: 20, right: 20, alignItems: 'center' },
  scannerFooterText: { color: '#FFFFFF', fontSize: 12, fontWeight: '700', backgroundColor: 'rgba(0,0,0,0.55)', overflow: 'hidden', paddingHorizontal: 14, paddingVertical: 9, borderRadius: 14 },
  addButton: { height: 54, borderRadius: 16, backgroundColor: '#263B2B', alignItems: 'center', justifyContent: 'center', marginTop: 20 },
  addButtonText: { color: '#FFFFFF', fontSize: 16, fontWeight: '800' },
});

export default function Root() {
  return <App />;
}
