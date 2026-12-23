# Pantry

A React Native pantry inventory app built with Expo.

## Run the app

```sh
npm install
npm run start
```

Open the project on a device with Expo Go or use the Android/iOS scripts in `package.json`. The first barcode scan asks for camera access.

## Publishing

The web build is configured for Vercel in `vercel.json`. Push this project to a GitHub repository, import it in Vercel, and deploy; Vercel builds the web app into `dist` and can redeploy future pushes.

The iOS bundle identifier and Android package name are both `com.dmstoler.pantry`. Store releases still require an Expo account, Apple and Google developer accounts, and EAS build/signing configuration. Complete those account and store-listing requirements before submitting builds.

## Barcode scanning

Scanning a barcode is optional; items can always be entered manually. The scanner reads UPC-A, UPC-E, EAN-13, and EAN-8 codes, then looks up the product name and package size in the Open Food Facts database. Product lookup requires an internet connection. If no listing is available, the UPC is retained and the name and size can be entered manually.

## Recipes and quantities

Tap an inventory item to edit its name, quantity, unit, storage, size, expiry date, or barcode. Add recipes manually or paste a recipe with an ingredient list. Recipe webpages can also be imported when the site permits the app to fetch its structured recipe data; otherwise, paste the recipe text instead. Ingredients are parsed locally from pasted text. Recipe photos are not imported in this web/Expo Go version.

The app suggests units based on the item name and offers common count, package, volume, and weight units, with a custom-unit option. For packages, enter the total amount left, including partial packages; quick fraction buttons make this easy. Enter the contents inside one unit, not the total across all packages, and the form shows the converted amount on hand (for example, `¾` of a 5 lb flour bag is 3.75 lb). Other examples: 4 butter sticks at `8 tbsp` each, 1 butter box with `32 tbsp` total, 2 cream-cheese packs at `8 oz` each, or 1 egg carton with `18 eggs`. Best-by dates are optional; add separate entries for different dates, and recipe comparisons combine matching entries and cooking uses the soonest-expiring stock first. Recipe quantities convert compatible units such as lb/oz, L/ml, cups/ml, and kg/g. Common cooking ingredients such as flour, butter, sugar, baking powder, cinnamon, salt, cream cheese, and cocoa can also convert between weight and volume using standard approximate densities; actual density varies with packing and brand. Common ingredient name variants such as salted/unsalted butter, all-purpose/plain flour, and chickpeas/garbanzo beans are matched, while distinct products such as almond milk and dairy milk are kept separate.

Select **Add missing to shopping list** to add quantities you do not have; check off or remove list entries in **Shopping**. **Bake / cook** subtracts matching recipe amounts from inventory and adds the recipe ingredients to the list as restock items. Ingredients that cannot be matched or converted are not deducted. You can also adjust inventory quantities at any time with the plus/minus controls or by editing an item.
