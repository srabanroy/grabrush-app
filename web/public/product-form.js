// Shared by the add and edit product pages: grocery fields, sale price and a preview of the customer's card.
const ProductForm = (() => {
  const AISLES = ['Produce', 'Dairy & eggs', 'Bakery', 'Meat & seafood', 'Pantry', 'Frozen', 'Drinks', 'Snacks', 'Other'];

  const groceryFields = `
    <fieldset class="grocery-fields" hidden>
      <legend>Grocery details</legend>
      <label>Brand* <input type="text" name="brand" maxlength="100"></label>
      <label>Size or weight <input type="text" name="size" maxlength="60" placeholder="16 oz"></label>
      <label>Product type <input type="text" name="product_type" maxlength="60" list="productTypes" placeholder="Whole milk"></label>
      <datalist id="productTypes"></datalist>
      <p class="hint">What the item is, whatever the brand. Use the same type for every brand so one offer can discount them all.</p>
      <label>Aisle <select name="grocery_type">${AISLES.map(a => `<option>${a}</option>`).join('')}</select></label>
      <label>Expiry date* <input type="date" name="expiry_date"></label>
      <p class="hint"><span data-grocery-rules></span></p>
    </fieldset>`;

  const dineInFields = `
    <fieldset class="grocery-fields dine-in-fields">
      <legend>Dine-in</legend>
      <label>Eat at your place? <select name="dine_in_enabled"><option value="false">No, pickup only</option><option value="true">Yes, dine-in only</option></select></label>
      <label data-dine-in>Dine-in from* <input type="time" name="dine_in_start"></label>
      <label data-dine-in>Dine-in allowed until* <input type="time" name="dine_in_end"></label>
      <label data-dine-in>Service charge (%)* <input type="number" name="service_charge_percent" min="0" step="0.01"></label>
      <p class="hint" data-dine-in>These hours apply every day. We stop selling the item for the day once they end. <span data-service-rules></span>The price customers see includes the service charge.</p>
      <p class="hint" data-dine-in role="status" data-breakdown></p>
    </fieldset>`;

  function dateInDays(days) {
    const d = new Date();
    d.setDate(d.getDate() + days);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function attach(form, photos) {
    const { elements } = form;
    const row = name => elements[name].closest('.row-2, .row') || elements[name].closest('label');
    row('category').insertAdjacentHTML('afterend', groceryFields + dineInFields);
    // The sale price goes in later, below the discount.
    row('discount').insertAdjacentHTML('afterend',
      '<label class="sale-price">Sale price (USD) <input type="number" name="sale_price" step="0.01" min="0.01"></label>');
    const grocery = form.querySelector('.grocery-fields');
    const pickup = row('pickup_start_time');
    const preview = form.querySelector('[data-listing-preview]');
    preview.innerHTML = '<h2 class="preview-title">What customers will see</h2><div class="listing-preview"></div>';
    elements.expiry_date.min = dateInDays(1);

    let rules = null;
    const number = name => Number(elements[name].value) || 0;
    const local = name => (elements[name].value ? new Date(elements[name].value) : null);

    function showSalePrice() {
      elements.sale_price.value = number('price') > 0 ? (number('price') * (1 - number('discount') / 100)).toFixed(2) : '';
    }

    function refresh() {
      const isGrocery = elements.category.value === 'grocery';
      if (isGrocery) elements.dine_in_enabled.value = 'false';
      const dineIn = elements.dine_in_enabled.value === 'true';
      form.querySelector('.dine-in-fields').hidden = isGrocery;
      form.querySelectorAll('[data-dine-in]').forEach(el => { el.hidden = !dineIn; });
      elements.dine_in_start.required = elements.dine_in_end.required = elements.service_charge_percent.required = dineIn;
      // A hidden field must not stop the form from being sent.
      elements.service_charge_percent.min = dineIn && rules ? rules.minServicePercent : 0;
      elements.service_charge_percent.max = dineIn && rules ? rules.maxServicePercent : '';
      grocery.hidden = !isGrocery;
      pickup.hidden = isGrocery || dineIn;
      elements.brand.required = elements.expiry_date.required = isGrocery;
      const price = number('price');
      const discount = Math.min(number('discount'), rules ? rules.maxDiscountPercent : 100);
      const service = dineIn ? number('service_charge_percent') : 0;
      const food = price * (1 - discount / 100);
      form.querySelector('[data-breakdown]').textContent = dineIn && price > 0
        ? `Before: ${GR.money(price)}. After ${discount}% off: ${GR.money(food)}. Service charge: ${GR.money(food * service / 100)}. Customer pays: ${GR.money(food * (1 + service / 100))}.` : '';
      const today = time => { const [h, m] = time.split(':').map(Number); const d = new Date(); d.setHours(h, m, 0, 0); return d; };
      const start = dineIn ? elements.dine_in_start.value && today(elements.dine_in_start.value) : local('pickup_start_time');
      const end = dineIn ? elements.dine_in_end.value && today(elements.dine_in_end.value) : local('pickup_end_time');
      preview.querySelector('.listing-preview').innerHTML = GR.productCard({
        type: 'product', id: 0, vendorId: 0, vendorName: 'Your store',
        name: elements.name.value || 'Product name', description: elements.description.value,
        image: photos()[0], photos: photos(), isPremium: ['true', '1'].includes(elements.is_premium.value),
        brand: isGrocery ? elements.brand.value : '', size: isGrocery ? elements.size.value : '',
        freshUntil: isGrocery ? elements.expiry_date.value : null,
        closeToExpiry: !!rules && isGrocery && !!elements.expiry_date.value && GR.daysLeft(elements.expiry_date.value) <= rules.closeToExpiryDays,
        pickupHours: rules && rules.defaultPickupHours,
        dineIn, servicePercent: service,
        originalPrice: price * (1 + service / 100), price: food * (1 + service / 100), savePercent: Math.round(discount),
        quantity: number('quantity'),
        pickupStart: isGrocery ? null : start, pickupEnd: isGrocery ? null : end
      });
      // The preview is a picture of the card, so nothing in it can be pressed or focused.
      preview.querySelector('.listing-preview').inert = true;
    }

    // Until the rules arrive the charge may be empty or below the minimum. The server checks it again.
    function raiseService() {
      if (rules && number('service_charge_percent') < rules.minServicePercent) elements.service_charge_percent.value = rules.minServicePercent;
    }

    GR.rules().then(current => {
      rules = current;
      elements.discount.max = rules.maxDiscountPercent;
      form.querySelector('[data-grocery-rules]').textContent = `We stop selling the item ${rules.minGroceryExpiryHours} hours before the end of its expiry day, and show "Close to expiry" in its last ${rules.closeToExpiryDays} days. Customers pick groceries up within ${rules.defaultPickupHours} hours of ordering.`;
      form.querySelector('[data-service-rules]').textContent = `The service charge is ${rules.minServicePercent}% to ${rules.maxServicePercent}%. `;
      raiseService();
      refresh();
    }).catch(error => GR.toast(error.message, true));

    form.addEventListener('input', event => {
      if (event.target.name === 'sale_price') {
        const sale = number('sale_price');
        if (number('price') > 0 && sale > 0 && sale <= number('price')) {
          elements.discount.value = ((1 - sale / number('price')) * 100).toFixed(2);
        }
      } else if (['price', 'discount'].includes(event.target.name)) showSalePrice();
      refresh();
    });
    form.addEventListener('change', refresh);

    function fill(product) {
      elements.brand.value = product.brand || '';
      elements.size.value = product.size || '';
      elements.product_type.value = product.product_type || '';
      elements.grocery_type.value = AISLES.includes(product.grocery_type) ? product.grocery_type : 'Other';
      elements.expiry_date.value = product.expiry_date ? product.expiry_date.slice(0, 10) : '';
      elements.dine_in_enabled.value = product.dine_in_enabled ? 'true' : 'false';
      elements.dine_in_start.value = (product.dine_in_start || '').slice(0, 5);
      elements.dine_in_end.value = (product.dine_in_end || '').slice(0, 5);
      elements.service_charge_percent.value = Number(product.service_charge_percent) || 0;
      raiseService();
      showSalePrice();
      refresh();
    }

    // Grocery stores list only groceries, restaurants everything else. An item's current category always stays.
    GR.request('/vendor/account/summary').then(({ data }) => {
      const grocer = data.vendor.business_type === 'grocery';
      if (grocer && !elements.category.value) elements.category.value = 'grocery';
      [...elements.category.options].forEach(option => {
        if (option.value !== elements.category.value && (option.value === 'grocery') !== grocer) option.remove();
      });
      refresh();
    }).catch(error => console.error(error));

    GR.request('/vendor/products').then(({ data }) => {
      const types = [...new Set(data.map(p => p.product_type).filter(Boolean))].sort();
      form.querySelector('#productTypes').innerHTML = types.map(t => `<option value="${GR.esc(t)}">`).join('');
    }).catch(error => console.error(error));

    refresh();
    return { refresh, fill };
  }

  return { attach };
})();
