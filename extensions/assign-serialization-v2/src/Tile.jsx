import "@shopify/ui-extensions/preact";
import { render } from 'preact';
import { useState, useEffect, useRef } from 'preact/hooks';
import { signal } from '@preact/signals';

/** @typedef {{name?: string}} LineItemProperty */
/** @typedef {{uuid: string, variantId?: number, title?: string, quantity?: number, properties?: Array<LineItemProperty> | Record<string, string> | null}} CartLineItem */
/** @typedef {{required: boolean, productTitle: string, productImage: string, variantGid: string}} MetafieldResult */
/** @typedef {{uuid: string, variantId?: number, productTitle: string, productImage: string, variantGid: string}} PendingSerialItem */

// Shared signal for pending serial item data (accessible by Modal)
export const pendingSerialItem = signal(/** @type {PendingSerialItem | null} */ (null));

export default async () => {
  console.log('[Tile] ===== TILE MODULE LOADED =====');
  render(<Extension />, document.body);
};

function Extension() {
  console.log('[Tile] Extension component rendering...');
  
  const { i18n, cart, action } = shopify;
  
  console.log('[Tile] shopify object available:', !!shopify);
  console.log('[Tile] cart object available:', !!cart);
  console.log('[Tile] cart.current available:', !!cart?.current);
  console.log('[Tile] cart.current.subscribe available:', typeof cart?.current?.subscribe);
  console.log('[Tile] action object available:', !!action);
  console.log('[Tile] action.presentModal available:', typeof action?.presentModal);
  
  // Track previous line item UUIDs to detect new additions
  const previousLineItemsRef = useRef(new Set());
  // Track items that are currently being processed (modal is open for them)
  const processingItemsRef = useRef(new Set());
  // Track items that have been successfully serialized (to avoid re-processing)
  const serializedItemsRef = useRef(new Set());
  const isCheckingRef = useRef(false);
  
  // Cache for metafield results (variantId -> required boolean)
  const metafieldCacheRef = useRef(new Map());
  
  const [itemsNeedingSerial, setItemsNeedingSerial] = useState(0);

  // Check if a line item has the Serial No: property
  /** @param {CartLineItem} lineItem */
  const hasSerialNumberProperty = (lineItem) => {
    const props = lineItem.properties;
    
    console.log(`[Tile] Checking Serial No: property for "${lineItem.title}" (uuid: ${lineItem.uuid}):`, {
      properties: props,
      propsType: typeof props,
      isArray: Array.isArray(props),
    });
    
    if (!props) {
      console.log(`[Tile] -> No properties found on line item`);
      return false;
    }
    
    // If it's an array, use .some()
    if (Array.isArray(props)) {
      if (props.length === 0) {
        console.log(`[Tile] -> Properties array is empty`);
        return false;
      }
      const hasSerial = props.some(
        (prop) => prop.name && (prop.name.toLowerCase() === 'serial no:' || prop.name.toLowerCase() === 'serial no')
      );
      console.log(`[Tile] -> Has Serial No: property (array check): ${hasSerial}`);
      return hasSerial;
    }
    
    // If it's an object (key-value pairs), check for the key
    if (typeof props === 'object') {
      const keys = Object.keys(props);
      const hasSerial = keys.some(
        (key) => key.toLowerCase() === 'serial no:' || key.toLowerCase() === 'serial no'
      );
      console.log(`[Tile] -> Has Serial No: property (object check): ${hasSerial}`);
      return hasSerial;
    }
    
    console.log(`[Tile] -> Properties is neither array nor object`);
    return false;
  };

  // Query the SerialNumberRequired metafield on a variant
  /** @param {number | undefined} variantId */
  const checkSerialNumberRequired = async (variantId) => {
    console.log(`[Tile] Checking SerialNumberRequired metafield for variantId: ${variantId}`);
    
    // Check cache first
    if (metafieldCacheRef.current.has(variantId)) {
      const cached = metafieldCacheRef.current.get(variantId);
      console.log(`[Tile] Found cached result for variantId ${variantId}:`, cached);
      return cached;
    }
    
    try {
      const variantGid = `gid://shopify/ProductVariant/${variantId}`;
      console.log(`[Tile] Constructed variantGid: ${variantGid}`);
      
      const query = `
        query getVariantMetafield($id: ID!) {
          productVariant(id: $id) {
            id
            product {
              id
              title
              featuredImage {
                url
              }
            }
            metafield(namespace: "custom", key: "SerialNumberRequired") {
              value
            }
          }
        }
      `;

      console.log(`[Tile] Sending GraphQL query to shopify:admin/api/graphql.json`);
      
      const response = await fetch('shopify:admin/api/graphql.json', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          query,
          variables: { id: variantGid },
        }),
      });

      console.log(`[Tile] GraphQL response status: ${response.status}`);
      
      const result = await response.json();
      console.log(`[Tile] GraphQL result:`, JSON.stringify(result, null, 2));
      
      if (result.data?.productVariant) {
        const variant = result.data.productVariant;
        const metafieldValue = variant.metafield?.value;
        
        console.log(`[Tile] Metafield value: "${metafieldValue}"`);
        console.log(`[Tile] Is metafield 'true'?: ${metafieldValue === 'true'}`);
        
        const returnValue = {
          required: metafieldValue === 'true',
          productTitle: variant.product.title,
          productImage: variant.product.featuredImage?.url || '',
          variantGid: variant.id,
        };
        
        // Cache the result
        metafieldCacheRef.current.set(variantId, returnValue);
        
        console.log(`[Tile] Returning metafield result:`, returnValue);
        return returnValue;
      }
      
      // Cache null result too
      const nullResult = { required: false, productTitle: '', productImage: '', variantGid: '' };
      metafieldCacheRef.current.set(variantId, nullResult);
      
      console.log(`[Tile] No productVariant in result, returning null`);
      return nullResult;
    } catch (error) {
      console.error('[Tile] ERROR checking SerialNumberRequired metafield:', error);
      return { required: false, productTitle: '', productImage: '', variantGid: '' };
    }
  };

  // Count items that need serial numbers but don't have them
  /** @param {CartLineItem[]} lineItems */
  const countItemsNeedingSerial = async (lineItems) => {
    let count = 0;
    
    for (const lineItem of lineItems) {
      // Skip if already has Serial No:
      if (hasSerialNumberProperty(lineItem)) {
        console.log(`[Tile] Item "${lineItem.title}" (uuid: ${lineItem.uuid}) already has serial, skipping count`);
        // Also mark as serialized so we don't try to process it again
        serializedItemsRef.current.add(lineItem.uuid);
        continue;
      }
      
      // Check if this variant requires a serial number
      const metafieldResult = await checkSerialNumberRequired(lineItem.variantId);
      
      if (metafieldResult && metafieldResult.required) {
        count++;
        console.log(`[Tile] Item "${lineItem.title}" (uuid: ${lineItem.uuid}) needs serial, count now: ${count}`);
      }
    }
    
    return count;
  };

  // Subscribe to cart changes
  useEffect(() => {
    console.log('[Tile] useEffect running - setting up cart subscription');
    
    if (!cart || !cart.current || typeof cart.current.subscribe !== 'function') {
      console.error('[Tile] ERROR: cart.current.subscribe is not available!');
      console.log('[Tile] cart object:', cart);
      console.log('[Tile] cart.current:', cart?.current);
      return;
    }
    
    console.log('[Tile] Calling cart.current.subscribe()...');
    
    const unsubscribe = cart.current.subscribe(async (currentCart) => {
      console.log('[Tile] ========================================');
      console.log('[Tile] CART SUBSCRIPTION CALLBACK TRIGGERED');
      console.log('[Tile] ========================================');
      console.log('[Tile] currentCart:', JSON.stringify(currentCart, null, 2));
      
      // Prevent re-entrancy
      if (isCheckingRef.current) {
        console.log('[Tile] Already checking, skipping (re-entrancy guard)');
        return;
      }
      isCheckingRef.current = true;
      console.log('[Tile] Set isCheckingRef to true');

      try {
        const lineItems = currentCart.lineItems || [];
        console.log(`[Tile] Number of line items in cart: ${lineItems.length}`);
        
        lineItems.forEach((item, index) => {
          console.log(`[Tile] Line item ${index}:`, {
            uuid: item.uuid,
            variantId: item.variantId,
            title: item.title,
            quantity: item.quantity,
            properties: item.properties,
          });
        });
        
        const currentLineItemUuids = new Set(lineItems.map((item) => item.uuid));
        console.log(`[Tile] Current line item UUIDs:`, Array.from(currentLineItemUuids));
        console.log(`[Tile] Previous line item UUIDs:`, Array.from(previousLineItemsRef.current));
        console.log(`[Tile] Processing items UUIDs:`, Array.from(processingItemsRef.current));
        console.log(`[Tile] Serialized items UUIDs:`, Array.from(serializedItemsRef.current));

        // Update serializedItemsRef - mark items that now have Serial No: property
        for (const lineItem of lineItems) {
          if (hasSerialNumberProperty(lineItem)) {
            if (!serializedItemsRef.current.has(lineItem.uuid)) {
              console.log(`[Tile] Marking item "${lineItem.title}" (uuid: ${lineItem.uuid}) as serialized`);
              serializedItemsRef.current.add(lineItem.uuid);
            }
            // Also remove from processingItemsRef since it's done
            if (processingItemsRef.current.has(lineItem.uuid)) {
              console.log(`[Tile] Removing ${lineItem.uuid} from processingItemsRef (now has serial)`);
              processingItemsRef.current.delete(lineItem.uuid);
            }
          }
        }
        
        // Find newly added line items - must be:
        // 1. Not in previous line items (truly new)
        // 2. Not currently being processed (modal open for it)
        // 3. Not already serialized
        const newLineItems = lineItems.filter(
          (item) => 
            !previousLineItemsRef.current.has(item.uuid) && 
            !processingItemsRef.current.has(item.uuid) &&
            !serializedItemsRef.current.has(item.uuid)
        );
        
        console.log(`[Tile] NEW line items detected: ${newLineItems.length}`);
        newLineItems.forEach((item, index) => {
          console.log(`[Tile] New item ${index}:`, {
            uuid: item.uuid,
            variantId: item.variantId,
            title: item.title,
          });
        });

        // Count items that actually need serial numbers (metafield = true AND no Serial No: property)
        const needingSerial = await countItemsNeedingSerial(lineItems);
        console.log(`[Tile] Items needing serial numbers: ${needingSerial}`);
        setItemsNeedingSerial(needingSerial);

        // Process each new line item
        console.log(`[Tile] Starting to process ${newLineItems.length} new line items...`);
        
        for (const lineItem of newLineItems) {
          console.log(`[Tile] Processing line item: "${lineItem.title}" (uuid: ${lineItem.uuid})`);
          
          // Check if it already has a Serial No: property
          if (hasSerialNumberProperty(lineItem)) {
            console.log(`[Tile] Line item "${lineItem.title}" already has Serial No: property, skipping`);
            serializedItemsRef.current.add(lineItem.uuid);
            continue;
          }

          // Query the metafield to check if serial number is required
          console.log(`[Tile] Querying metafield for variantId: ${lineItem.variantId}`);
          const metafieldResult = await checkSerialNumberRequired(lineItem.variantId);
          
          console.log(`[Tile] Metafield result:`, metafieldResult);
          
          if (metafieldResult && metafieldResult.required) {
            console.log(`[Tile] *** SERIAL NUMBER IS REQUIRED for: "${lineItem.title}" (uuid: ${lineItem.uuid}) ***`);
            
            // Mark as being processed BEFORE setting pendingSerialItem
            processingItemsRef.current.add(lineItem.uuid);
            console.log(`[Tile] Added ${lineItem.uuid} to processingItemsRef`);
            
            // Store the line item info for the modal to use
            // CRITICAL: This must include the correct UUID for this specific line item
            pendingSerialItem.value = {
              uuid: lineItem.uuid,
              variantId: lineItem.variantId,
              productTitle: metafieldResult.productTitle,
              productImage: metafieldResult.productImage,
              variantGid: metafieldResult.variantGid,
            };
            console.log(`[Tile] Set pendingSerialItem with UUID ${lineItem.uuid}:`, pendingSerialItem.value);
            
            // Present the modal for serial number entry
            console.log(`[Tile] Calling action.presentModal()...`);
            action.presentModal();
            console.log(`[Tile] action.presentModal() called`);
            
            // Only process one item at a time
            console.log(`[Tile] Breaking loop - only process one item at a time`);
            break;
          } else {
            console.log(`[Tile] Serial number NOT required for: "${lineItem.title}"`);
          }
        }

        // Update the previous line items set
        previousLineItemsRef.current = currentLineItemUuids;
        console.log(`[Tile] Updated previousLineItemsRef to:`, Array.from(previousLineItemsRef.current));
        
        // Clean up refs for items that are no longer in cart
        for (const uuid of processingItemsRef.current) {
          if (!currentLineItemUuids.has(uuid)) {
            processingItemsRef.current.delete(uuid);
            console.log(`[Tile] Removed ${uuid} from processingItemsRef (no longer in cart)`);
          }
        }
        for (const uuid of serializedItemsRef.current) {
          if (!currentLineItemUuids.has(uuid)) {
            serializedItemsRef.current.delete(uuid);
            console.log(`[Tile] Removed ${uuid} from serializedItemsRef (no longer in cart)`);
          }
        }
      } finally {
        isCheckingRef.current = false;
        console.log('[Tile] Set isCheckingRef to false');
        console.log('[Tile] ========================================');
      }
    });
    
    console.log('[Tile] cart.current.subscribe() returned, unsubscribe function:', !!unsubscribe);

    return () => {
      console.log('[Tile] Cleanup - unsubscribing from cart');
      if (unsubscribe) unsubscribe();
    };
  }, []);

  // Determine the subtitle based on items needing serial numbers
  const subtitle = itemsNeedingSerial > 0 
    ? `${itemsNeedingSerial} item${itemsNeedingSerial === 1 ? '' : 's'} Need Serial No's` 
    : 'Serial Numbers';

  console.log(`[Tile] Rendering tile with subtitle: "${subtitle}"`);

  return (
    <s-tile
      heading={i18n.translate('tile_heading')}
      subheading={subtitle}
      onClick={() => {
        console.log('[Tile] Tile clicked - manually presenting modal');
        action.presentModal();
      }}
      itemCount={itemsNeedingSerial > 0 ? itemsNeedingSerial : undefined}
    />
  );
}
